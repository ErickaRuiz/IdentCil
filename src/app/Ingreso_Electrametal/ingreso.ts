import { Component, ChangeDetectorRef, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { NavController, ToastController, AlertController } from '@ionic/angular';
import { SupabaseService } from '../services/supabase';
import { normalizarSerie, obtenerEstado, cargarEstados, estaDentro, haSalido, EstadoCilindro } from '../services/cilindro-estado';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import { MENSAJE_ESCANER_DESCARGANDO, prepararEscanerQR } from '../services/escaner-qr';
import { IdentificacionFotoService } from '../services/identificacion-foto';
import { TrazaIA } from '../services/detector-cilindros';
import {
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonButton,
  IonIcon,
  IonContent,
  IonCard,
  IonCardContent,
  IonItem,
  IonLabel,
  IonSelect,
  IonSelectOption,
  IonInput,
  IonFooter,
  IonSpinner, IonModal
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  arrowBackOutline,
  searchOutline,
  qrCodeOutline,
  trashOutline,
  checkmarkDoneOutline, checkmarkOutline, cameraOutline, flaskOutline, addCircleOutline, closeCircleOutline, chevronForwardOutline, timeOutline, alertCircleOutline
} from 'ionicons/icons';
import { IonList, IonSearchbar } from "@ionic/angular";

@Component({
  selector: 'app-ingreso',
  templateUrl: './ingreso.html',
  styleUrls: ['./ingreso.scss'],
  standalone: true,
  imports: [IonSearchbar, IonList,
    CommonModule,
    FormsModule,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonIcon,
    IonContent,
    IonCard,
    IonCardContent,
    IonItem,
    IonLabel,
    IonSelect,
    IonSelectOption,
    IonInput,
    IonSpinner,
    IonModal
  ]
})
export class IngresoPage implements OnInit {

  razonSocial: string = 'ELECTRAMETAL NORPERU SAC';
  rucProveedor: string = '20536193805';
  propiedad: string = 'ELECTRAMETAL';
  estado: string = 'VACIO';

  serieActual: string = '';
  listaCilindros: any[] = [];
  cargando: boolean = false;

  // Variables de Almacén
  almacenId: number | null = null;
  observacion: string = '';
  listaAlmacenes: any[] = [];

  // Variables de Entidades
  entidadSeleccionadaId: number | null = null;
  listaEntidades: any[] = [];
  todasLasEntidades: any[] = [];

  // Cómo se identificó el cilindro que se está buscando ahora. Se guarda
  // con cada cilindro del ingreso para poder medir cuántos se identifican
  // por foto, por QR o a mano, y cuántas lecturas de la IA se corrigieron.
  metodoIdentificacion: 'manual' | 'qr' | 'foto' = 'manual';
  trazaIAActual: TrazaIA | null = null;

  tipoGasSeleccionado: string = '';
  marcaSeleccionada: string = '';
  capacidadSeleccionada: string = '';

  // --- Rango de fechas para revisar los ingresos y devoluciones de la entidad elegida ---
  fechaInicio: string = this.fechaISO(this.sumarDias(new Date(), -30));
  fechaFin: string = this.fechaISO(new Date());

  // Cilindros de la entidad (cliente o proveedor) dentro del rango, agrupados por tipo de gas
  gruposIngresos: { gas: string; items: { serie: string; fecha: string; almacen: string }[] }[] = [];
  gruposDevueltos: { gas: string; items: { serie: string; fecha: string; almacen: string }[] }[] = [];
  totalIngresos: number = 0;
  totalDevueltos: number = 0;
  cargandoMovimientos: boolean = false;
  private consultaMovimientos: number = 0;

  // --- Modo edición: se llega desde el Historial con ?editar=<id> ---
  modoEdicion: boolean = false;
  ingresoEditandoId: any = null;
  // Series que ya pertenecían a este registro antes de editarlo (no cuentan como duplicadas)
  private seriesOriginalesEdicion: Set<string> = new Set();

  constructor(
    private supabaseService: SupabaseService,
    private navCtrl: NavController,
    private toastCtrl: ToastController,
    private cdRef: ChangeDetectorRef,
    private alertController: AlertController,
    private router: Router,
    private route: ActivatedRoute,
    private identificacionFoto: IdentificacionFotoService
  ) {
    addIcons({ arrowBackOutline, timeOutline, alertCircleOutline, searchOutline, chevronForwardOutline, cameraOutline, checkmarkDoneOutline, addCircleOutline, trashOutline, closeCircleOutline, flaskOutline, qrCodeOutline, checkmarkOutline });
  }


  async mostrarAlerta(titulo: string, mensaje: string) {
    const alert = await this.alertController.create({
      header: titulo,
      message: mensaje,
      buttons: ['OK']
    });

    await alert.present();
  }
  async ngOnInit() {
    await Promise.all([
      this.cargarAlmacenes(),
      this.cargarEntidades()
    ]);

    // Si vienes del Historial con "Editar", se carga ese registro en este mismo formulario
    this.route.queryParamMap.subscribe(params => {
      const id = params.get('editar');
      if (id) {
        this.cargarIngresoParaEdicion(id);
      }
    });
  }

  /**
   * Carga un ingreso ya guardado en el formulario completo (propiedad, empresa/cliente,
   * estado, almacén, observación y lista de cilindros) para poder modificarlo.
   */
  async cargarIngresoParaEdicion(id: string) {
    this.cargando = true;
    this.cdRef.detectChanges();

    try {
      const { data, error } = await this.supabaseService.supabase
        .from('ingreso_cilindros')
        .select('*')
        .eq('id', id)
        .single();

      if (error || !data) {
        throw error || new Error('No se encontró el registro.');
      }

      this.modoEdicion = true;
      this.ingresoEditandoId = data.id;

      // Propiedad primero: al cambiarla se recarga la lista de empresas/clientes
      this.propiedad = data.propiedad || 'ELECTRAMETAL';
      await this.onPropiedadChange();
      this.entidadSeleccionadaId = data.cliente_id ?? null;

      this.estado = data.estado || 'VACIO';
      this.almacenId = data.almacen_id ?? this.almacenId;
      this.observacion = data.observacion || '';

      const cilindros = Array.isArray(data.cilindros_ingresados) ? data.cilindros_ingresados : [];
      this.listaCilindros = cilindros
        .map((c: any) => ({
          numeroSerie: c.numero_serie || c.numeroSerie || c.serie || '',
          tipoGas: c.tipo_gas || c.tipoGas || '',
          capacidad: c.capacidad || '',
          registrado: true,
          metodoIdentificacion: c.metodo_identificacion || 'manual',
          ia: c.ia || null
        }))
        .filter((c: any) => c.numeroSerie);

      this.seriesOriginalesEdicion = new Set(
        this.listaCilindros.map((c: any) => normalizarSerie(c.numeroSerie))
      );

      this.cilindroEncontrado = null;
      this.serieActual = '';
    } catch (err: any) {
      console.error('Error al cargar el ingreso para editar:', err);
      await this.mostrarAlerta('Error', err?.message || 'No se pudo cargar el registro para editar.');
      this.modoEdicion = false;
      this.ingresoEditandoId = null;
    } finally {
      this.cargando = false;
      this.cdRef.detectChanges();
    }
  }

  regresar() {
    this.navCtrl.back();
  }

  async cargarAlmacenes() {
    try {
      const { data, error } = await this.supabaseService.supabase
        .from('almacenes')
        .select('id, nombre') // Trae la clave primaria y el nombre del almacén
        .order('nombre', { ascending: true });

      if (error) {
        console.error('Error al obtener almacenes:', error);
      } else {
        this.listaAlmacenes = data || [];

        // Opcional: Seleccionar el primer almacén por defecto (no al editar un registro)
        if (this.listaAlmacenes.length > 0 && !this.modoEdicion) {
          this.almacenId = this.listaAlmacenes[0].id;
        }
      }
    } catch (err) {
      console.error('Error al conectar con la tabla almacenes:', err);
    }
  }

  // Llámalo dentro del ciclo de vida de la página
  ionViewWillEnter() {
    this.cargarAlmacenes();
  }

  async cargarEntidades() {
    try {
      const { data, error } = await this.supabaseService.supabase
        .from('clientes')
        .select('*');

      if (error) throw error;

      this.todasLasEntidades = data || [];

      if (this.propiedad) {
        this.onPropiedadChange();
      }
    } catch (err: any) {
      console.error('Error al cargar entidades:', err);
    }
  }

  async onPropiedadChange() {
    this.entidadSeleccionadaId = null;
    this.listaEntidades = [];
    this.entidadesFiltradas = [];
    this.cargarMovimientosEntidad();

    if (this.propiedad === 'ELECTRAMETAL') return;

    // Cada "Propiedad" tiene su propia tabla: Proveedor -> proveedores (RUC), Cliente -> clientes (RUC y DNI).
    const tabla = this.propiedad === 'Proveedor' ? 'proveedores' : 'clientes';

    const { data, error } = await this.supabaseService.supabase
      .from(tabla)
      .select('*');

    if (error) {
      console.error('Error al cargar entidades:', error);
      return;
    }

    if (data) {
      // Cada lista viene completa de su tabla: proveedores (solo RUC) o clientes (RUC y DNI)
      this.listaEntidades = data;

      this.entidadesFiltradas = [...this.listaEntidades];
      this.cdRef.detectChanges();
    }
  }


  buscarEntidadPorDoc(doc: string) {
    const entidadEncontrada = this.todasLasEntidades.find((ent: any) => {
      const numeroDoc = String(
        ent.numero_documento || ent.num_doc || ent.ruc || ent.dni || ent.ruc_dni || ''
      ).trim();
      return numeroDoc === doc.trim();
    });

    if (entidadEncontrada) {
      this.entidadSeleccionadaId = entidadEncontrada.id;
    } else {
      this.entidadSeleccionadaId = null;
    }
  }

  filtrarPorDigitos(event: any) {
    const valor = event.detail.value || '';
    if (this.propiedad === 'Proveedor' && valor.length === 11) {
      this.buscarEntidadPorDoc(valor);
    } else if (this.propiedad === 'Cliente' && valor.length === 8) {
      this.buscarEntidadPorDoc(valor);
    }
  }

  obtenerUnidadMedida(tipoGas: string): string {
    if (!tipoGas) return '';
    const gas = tipoGas.toUpperCase();

    if (gas.includes('ACETILENO') || gas.includes('DIÓXIDO') || gas.includes('DIOXIDO') || gas.includes('CO2')) {
      return 'Kg';
    }
    return 'm³';
  }

  // Variable para almacenar el cilindro encontrado y mostrarlo en pantalla
  cilindroEncontrado: any = null;

  // Dueño del cilindro encontrado (tal como está registrado en el cilindro) y su tipo
  duenoCilindro: any = null;
  duenoTipo: '' | 'ELECTRAMETAL' | 'Proveedor' | 'Cliente' = '';

  get duenoCilindroNombre(): string {
    return (this.duenoCilindro?.nombre_razon_social || '').toUpperCase() || 'SIN DUEÑO ASIGNADO';
  }

  get duenoCilindroDocumento(): string {
    const c = this.duenoCilindro;
    return c?.num_documento ? `${c.tipo_documento || 'DOC'}: ${c.num_documento}` : '';
  }

  /**
   * Toma el dueño registrado en el cilindro, decide si es ELECTRAMETAL, Proveedor o
   * Cliente, y (si no se está editando un ingreso) deja Propiedad y la entidad ya elegidas.
   */
  private async aplicarDuenoDelCilindro(cilindro: any) {
    const c = cilindro?.clientes;
    this.duenoCilindro = (Array.isArray(c) ? c[0] : c) || null;
    this.duenoTipo = '';
    if (!this.duenoCilindro) return;

    const doc = String(this.duenoCilindro.num_documento || '').trim();
    let entidadId = this.duenoCilindro.id;

    if (doc && doc === this.rucProveedor) {
      this.duenoTipo = 'ELECTRAMETAL';
    } else {
      // Si su RUC está en la tabla de proveedores es Proveedor; si no, es Cliente
      const { data } = await this.supabaseService.supabase.from('proveedores').select('*');
      const proveedor = (data || []).find((p: any) =>
        doc && String(p.ruc || p.num_documento || p.numero_documento || '').trim() === doc
      );
      if (proveedor) {
        this.duenoTipo = 'Proveedor';
        entidadId = proveedor.id;
      } else {
        this.duenoTipo = 'Cliente';
      }
    }

    // Al editar un ingreso ya guardado no se cambia su propiedad
    if (this.modoEdicion) return;

    this.propiedad = this.duenoTipo;
    await this.onPropiedadChange();
    if (this.duenoTipo !== 'ELECTRAMETAL') {
      this.entidadSeleccionadaId = entidadId;
      this.cargarMovimientosEntidad();
    }
  }

  async buscarCilindroPorSerie() {
    const serieLimpia = normalizarSerie(this.serieActual);
    if (!serieLimpia) return;

    // 1. No repetir la serie dentro de la lista que se está armando ahora
    const existeEnLista = this.listaCilindros.some(c => normalizarSerie(c.numeroSerie) === serieLimpia);
    if (existeEnLista) {
      await this.mostrarAlerta(
        'Serie repetida en la lista',
        `El número de serie ${serieLimpia} ya fue agregado a la lista actual.`
      );
      this.serieActual = '';
      return;
    }

    // 2. Estado ACTUAL del cilindro = su ÚLTIMO movimiento en los historiales
    //    (ingresos, salidas y recojos). Un cilindro repite el ciclo ingreso ->
    //    salida -> recojo muchas veces, así que haber ingresado antes NO
    //    bloquea: solo se bloquea si YA está dentro de planta (duplicado).
    let estado: EstadoCilindro;
    try {
      estado = await obtenerEstado(this.supabaseService.supabase, serieLimpia);
    } catch (err: any) {
      console.error('Error al verificar el estado del cilindro:', err);
      await this.mostrarAlerta(
        'No se pudo verificar',
        `No se pudo confirmar el estado del cilindro ${serieLimpia}.\n\nDetalle: ${err?.message || err}`
      );
      this.serieActual = '';
      return;
    }

    // Regla: el INGRESO de un cilindro es una sola vez. Si ya tiene movimientos
    // (está dentro de planta o salió a un cliente), el regreso se hace con RECOJO.
    // OJO: un cilindro que salió DIRECTO (sin haber ingresado nunca) no figura en el
    // Historial de Ingresos, así que NO se bloquea: solo se bloquea si ya tuvo un ingreso.
    if ((estaDentro(estado) || haSalido(estado)) && !this.seriesOriginalesEdicion.has(serieLimpia)) {
      let yaIngresado = true; // ante la duda (error de consulta) se bloquea, como antes
      try {
        yaIngresado = await this.tuvoIngresoPrevio(serieLimpia);
      } catch (err) {
        console.error('No se pudo revisar el Historial de Ingresos:', err);
      }

      if (yaIngresado) {
        // Si sigue DENTRO de planta, lo que corresponde es la SALIDA;
        // el RECOJO solo aplica cuando el cilindro ya salió.
        let mensaje: string;
        if (estaDentro(estado)) {
          const almacen = await this.obtenerAlmacenDelUltimoIngreso(serieLimpia);
          mensaje = almacen
            ? `El cilindro ${serieLimpia} ya fue ingresado y está en el almacén ${almacen}, realice la SALIDA.`
            : `El cilindro ${serieLimpia} ya fue ingresado y sigue en planta, realice la SALIDA.`;
        } else {
          mensaje = `El cilindro ${serieLimpia} ya fue ingresado y salió de planta, utilice la Opción RECOJO.`;
        }
        await this.mostrarAlerta('Cilindro ya ingresado', mensaje);
        this.serieActual = '';
        return;
      }
    }

    if (haSalido(estado)) {
      this.mostrarToast(
        `Este cilindro figuraba fuera (${estado.destino || 'con un cliente'}). Se registrará su regreso.`,
        'medium'
      );
    }

    // 3. Datos reales del cilindro desde el inventario (si existe)
    //    Se busca sin distinguir mayúsculas/minúsculas (igual que Registro de
    //    Cilindros): si la serie se registró como "6665889y" y aquí se lee como
    //    "6665889Y", antes no la encontraba y mostraba datos vacíos.
    const cilindro = await this.buscarCilindroEnInventario(serieLimpia, this.serieActual);

    if (!cilindro && !haSalido(estado)) {
      this.mostrarToast(
        'Esta serie no está registrada en el inventario. Regístrela primero en Registro de Cilindros.',
        'warning'
      );
    }

    this.cilindroEncontrado = cilindro
      ? {
          // Se muestra la serie tal como quedó registrada en el inventario
          numero_serie: cilindro.numero_serie || serieLimpia,
          tipo_gas: cilindro.tipo_gas || 'SIN REGISTRAR',
          marca: cilindro.marca || 'N/A',
          capacidad_texto: this.textoCapacidad(cilindro),
          litros_texto: cilindro.litros ? `${cilindro.litros} L` : '',
          registrado: true
        }
      : {
          numero_serie: serieLimpia,
          tipo_gas: 'OXÍGENO',
          marca: 'N/A',
          capacidad_texto: '',
          litros_texto: '',
          registrado: false
        };

    if (cilindro) {
      await this.aplicarDuenoDelCilindro(cilindro);
    } else {
      this.duenoCilindro = null;
      this.duenoTipo = '';
    }

    this.cdRef.detectChanges();
  }

  /**
   * ¿Esta serie ya figura en el Historial de Ingresos (tabla ingreso_cilindros)?
   * Un cilindro que salió directo, sin ingresar nunca, devuelve false.
   * Se compara estandarizada (mayúsculas, sin espacios), así que "6665889y" y "6665889Y" son la misma.
   */
  private async tuvoIngresoPrevio(serie: string): Promise<boolean> {
    const objetivo = normalizarSerie(serie);
    if (!objetivo) return false;

    const PAGINA = 1000;
    for (let desde = 0; ; desde += PAGINA) {
      const { data, error } = await this.supabaseService.supabase
        .from('ingreso_cilindros')
        .select('cilindros_ingresados')
        .order('id', { ascending: true })
        .range(desde, desde + PAGINA - 1);

      if (error) throw error;
      const filas: any[] = data || [];

      for (const fila of filas) {
        let lista: any = fila.cilindros_ingresados;
        if (typeof lista === 'string') {
          try { lista = JSON.parse(lista); } catch { lista = []; }
        }
        if (!Array.isArray(lista)) continue;

        const encontrado = lista.some((c: any) =>
          normalizarSerie(c?.numero_serie ?? c?.numeroSerie ?? c?.serie ?? (typeof c === 'string' ? c : '')) === objetivo
        );
        if (encontrado) return true;
      }

      if (filas.length < PAGINA) return false;
    }
  }

  /**
   * Nombre del almacén (tabla `almacenes`) donde se hizo el ÚLTIMO ingreso de esta serie.
   * Recorre el Historial de Ingresos del más reciente al más antiguo y se detiene en el
   * primero que contiene la serie. Si no se puede determinar, devuelve ''.
   */
  private async obtenerAlmacenDelUltimoIngreso(serie: string): Promise<string> {
    const objetivo = normalizarSerie(serie);
    if (!objetivo) return '';

    try {
      const PAGINA = 1000;
      for (let desde = 0; ; desde += PAGINA) {
        const { data, error } = await this.supabaseService.supabase
          .from('ingreso_cilindros')
          .select('almacen_id, cilindros_ingresados')
          .order('id', { ascending: false })
          .range(desde, desde + PAGINA - 1);

        if (error) throw error;
        const filas: any[] = data || [];

        for (const fila of filas) {
          let lista: any = fila.cilindros_ingresados;
          if (typeof lista === 'string') {
            try { lista = JSON.parse(lista); } catch { lista = []; }
          }
          if (!Array.isArray(lista)) continue;

          const encontrado = lista.some((c: any) =>
            normalizarSerie(c?.numero_serie ?? c?.numeroSerie ?? c?.serie ?? (typeof c === 'string' ? c : '')) === objetivo
          );
          if (encontrado) {
            const alm = this.listaAlmacenes.find((a: any) => String(a.id) === String(fila.almacen_id));
            return alm?.nombre || '';
          }
        }

        if (filas.length < PAGINA) return '';
      }
    } catch (err) {
      console.error('No se pudo obtener el almacén del último ingreso:', err);
      return '';
    }
  }

  private escaparIlike(texto: string): string {
    return texto.replace(/[\\%_]/g, m => '\\' + m);
  }

  // Busca el cilindro en el inventario sin distinguir mayúsculas. Prueba primero la
  // serie normalizada y, si no aparece, lo que se escribió/escaneó tal cual.
  private async buscarCilindroEnInventario(...candidatos: string[]): Promise<any | null> {
    const probados = new Set<string>();

    for (const candidato of candidatos) {
      const texto = (candidato || '').trim();
      if (!texto || probados.has(texto.toLowerCase())) continue;
      probados.add(texto.toLowerCase());

      const { data } = await this.supabaseService.supabase
        .from('cilindros')
        .select('*, clientes ( id, nombre_razon_social, tipo_documento, num_documento )')
        .ilike('numero_serie', this.escaparIlike(texto))
        .limit(1)
        .maybeSingle();

      if (data) return data;
    }

    return null;
  }

  // Capacidad tal como se registra en Registro de Cilindros:
  // acetileno -> contenido en kg; demás gases -> contenido con su unidad (M3 / KG).
  private textoCapacidad(c: any): string {
    if (!c?.contenido) return '';
    const esAcetileno = String(c.tipo_gas || '').toUpperCase() === 'ACETILENO';
    const unidad = esAcetileno ? 'kg' : (c.unidad_medida || '');
    return `${c.contenido} ${unidad}`.trim();
  }

  /**
   * Clase de color según el tipo de gas (sin depender de tildes ni mayúsculas).
   */
  obtenerClaseBadgeGas(tipoGas: string | null | undefined): string {
    if (!tipoGas) return '';

    const valor = tipoGas
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toUpperCase();

    if (valor.includes('OXIGENO')) return 'badge-oxigeno';
    if (valor.includes('ACETILENO')) return 'badge-acetileno';
    if (valor.includes('ARGON')) return 'badge-argon';
    if (valor.includes('NITROGENO')) return 'badge-nitrogeno';
    if (valor.includes('DIOXIDO') || valor === 'CO2') return 'badge-co2';
    if (valor.includes('MEZCLA')) return 'badge-mezcla';

    return '';
  }

  agregarCilindroALista() {
    if (!this.cilindroEncontrado) return;

    // Un cilindro que no está en la tabla `cilindros` no se puede agregar a la lista
    if (!this.cilindroEncontrado.registrado) {
      this.mostrarToast('Esta serie no está registrada en el inventario.', 'warning');
      return;
    }

    const serie = this.cilindroEncontrado.numero_serie;

    // Chequeo de seguridad preventivo
    const yaExiste = this.listaCilindros.some(item => normalizarSerie(item.numeroSerie) === normalizarSerie(serie));
    if (yaExiste) {
      this.mostrarAlerta('Atención', 'Este cilindro ya está en la lista.');
      return;
    }

    this.listaCilindros.push({
      numeroSerie: serie,
      tipoGas: this.cilindroEncontrado.tipo_gas,
      capacidad: this.cilindroEncontrado.capacidad_texto || '',
      registrado: !!this.cilindroEncontrado.registrado,
      metodoIdentificacion: this.metodoIdentificacion,
      ia: this.trazaIAActual
    });

    this.cilindroEncontrado = null;
    this.serieActual = '';
    this.metodoIdentificacion = 'manual';
    this.trazaIAActual = null;
    this.cdRef.detectChanges();
  }

  async abrirEscanerML() {
    try {
      const status = await BarcodeScanner.requestPermissions();
      if (!status.camera) {
        this.mostrarToast('Permiso de cámara denegado.', 'warning');
        return;
      }

      if (!(await prepararEscanerQR())) {
        this.mostrarToast(MENSAJE_ESCANER_DESCARGANDO, 'warning');
        return;
      }

      const { barcodes } = await BarcodeScanner.scan();

      if (barcodes.length > 0) {
        const codigoLeido = barcodes[0].rawValue;
        if (codigoLeido) {
          this.serieActual = codigoLeido;
          this.metodoIdentificacion = 'qr';
          this.trazaIAActual = null;
          await this.buscarCilindroPorSerie();
        }
      }
    } catch (err: any) {
      this.mostrarToast('Error al escanear: ' + (err.message || err), 'danger');
    }
  }

  /**
   * Identifica el cilindro con una foto del troquelado. La IA propone el
   * número y el operario lo confirma antes de seguir; a partir de ahí el
   * flujo es el mismo que al escribirlo o escanear el QR.
   */
  async identificarPorFoto() {
    const resultado = await this.identificacionFoto.identificar();
    if (!resultado) return;

    this.serieActual = resultado.serie;
    this.metodoIdentificacion = 'foto';
    this.trazaIAActual = resultado.traza;
    await this.buscarCilindroPorSerie();
  }

  eliminarSerie(index: number) {
    this.listaCilindros.splice(index, 1);
    this.cdRef.detectChanges();
  }

  async guardarIngreso() {
    // Evita que un doble toque guarde dos veces el mismo ingreso
    if (this.cargando) return;

    // 1. Validar lista de cilindros
    if (!this.listaCilindros || this.listaCilindros.length === 0) {
      await this.mostrarAlerta('Atención', 'Debe agregar al menos un cilindro a la lista antes de guardar.');
      return;
    }

    // 2. Validar selección de Almacén
    if (!this.almacenId) {
      await this.mostrarAlerta('Atención', 'Por favor seleccione un almacén destino.');
      return;
    }

    // 3. Validar selección de Cliente/Empresa si no es ELECTRAMETAL
    if (this.propiedad !== 'ELECTRAMETAL' && !this.entidadSeleccionadaId) {
      const tipo = this.propiedad === 'Proveedor' ? 'un Proveedor (RUC)' : 'un Cliente (RUC o DNI)';
      await this.mostrarAlerta('Atención', `Por favor seleccione ${tipo}.`);
      return;
    }

    this.cargando = true;
    this.cdRef.detectChanges();

    try {
      const series = this.listaCilindros
        .map(item => normalizarSerie(item.numeroSerie || item.numero_serie))
        .filter(s => s !== '');

      // 4. Verificación final anti-duplicados: ninguno debe estar ya DENTRO
      //    (por ejemplo, si otro dispositivo lo ingresó mientras se armaba la lista).
      const estados = await cargarEstados(this.supabaseService.supabase);
      const conMovimientos = series.filter(s =>
        (estaDentro(estados.get(s)) || haSalido(estados.get(s))) && !this.seriesOriginalesEdicion.has(s)
      );
      // Solo cuentan los que de verdad figuran en el Historial de Ingresos
      const yaDentro: string[] = [];
      for (const s of conMovimientos) {
        if (await this.tuvoIngresoPrevio(s)) yaDentro.push(s);
      }

      if (yaDentro.length > 0) {
        this.cargando = false;
        this.cdRef.detectChanges();

        // Los que siguen en planta necesitan SALIDA; los que ya salieron, RECOJO
        const enPlanta = yaDentro.filter(s => estaDentro(estados.get(s)));
        const fuera = yaDentro.filter(s => !estaDentro(estados.get(s)));

        // Almacén de cada cilindro que sigue en planta (según el último ingreso)
        const etiquetasPlanta: string[] = [];
        for (const sp of enPlanta) {
          const alm = await this.obtenerAlmacenDelUltimoIngreso(sp);
          etiquetasPlanta.push(alm ? `${sp} (almacén ${alm})` : sp);
        }

        let mensaje: string;
        if (yaDentro.length === 1) {
          if (enPlanta.length === 1) {
            const alm = await this.obtenerAlmacenDelUltimoIngreso(enPlanta[0]);
            mensaje = alm
              ? `El cilindro ${enPlanta[0]} ya fue ingresado y está en el almacén ${alm}, realice la SALIDA.`
              : `El cilindro ${enPlanta[0]} ya fue ingresado y sigue en planta, realice la SALIDA.`;
          } else {
            mensaje = `El cilindro ${fuera[0]} ya fue ingresado y salió de planta, utilice la Opción RECOJO.`;
          }
        } else {
          const partes: string[] = [];
          if (enPlanta.length) partes.push(`Siguen en planta (realice la SALIDA): ${etiquetasPlanta.join(', ')}.`);
          if (fuera.length) partes.push(`Ya salieron (utilice la Opción RECOJO): ${fuera.join(', ')}.`);
          mensaje = `Estos cilindros ya fueron ingresados. ${partes.join(' ')}`;
        }

        await this.mostrarAlerta('Cilindro ya ingresado', mensaje);
        return;
      }

      // 5. Mapear payload de cilindros para la columna JSONB
      const cilindrosPayload = this.listaCilindros.map(item => ({
        // Estandarizada (mayúsculas, sin espacios) para que siempre se encuentre igual
        numero_serie: normalizarSerie(item.numeroSerie || item.numero_serie || ''),
        tipo_gas: item.tipoGas || item.tipo_gas || '',
        capacidad: item.capacidad || item.litros || item.contenido || '',
        // Trazabilidad de la identificación. Va dentro del JSONB, así que no
        // requiere cambiar el esquema de la tabla.
        metodo_identificacion: item.metodoIdentificacion || 'manual',
        ...(item.ia ? { ia: item.ia } : {})
      }));

      // 6. Usuario autenticado
      const userRes = await this.supabaseService.supabase.auth.getUser();
      const usuarioId = userRes?.data?.user?.id || null;

      const datosIngreso = {
        propiedad: this.propiedad,
        cliente_id: this.propiedad !== 'ELECTRAMETAL' ? this.entidadSeleccionadaId : null,
        estado: this.estado,
        almacen_id: Number(this.almacenId),
        observacion: this.observacion ? this.observacion.trim() : null,
        cilindros_ingresados: cilindrosPayload,
        usuario_id: usuarioId
      };

      if (this.modoEdicion && this.ingresoEditandoId) {
        // 7a. Edición: se actualiza el mismo registro (se conserva el usuario que lo creó)
        const datosActualizar: any = { ...datosIngreso };
        delete datosActualizar.usuario_id;

        const { error } = await this.supabaseService.supabase
          .from('ingreso_cilindros')
          .update(datosActualizar)
          .eq('id', this.ingresoEditandoId);

        if (error) throw error;

        if (this.propiedad === 'Proveedor') {
          await this.pasarCilindrosAElectrametal(series);
        }

        await this.mostrarAlerta('¡Éxito!', 'El ingreso se ha actualizado correctamente.');
        this.modoEdicion = false;
        this.ingresoEditandoId = null;
        this.seriesOriginalesEdicion = new Set();
        this.navCtrl.back();
      } else {
        // 7b. Registrar el movimiento de ingreso. Con este registro el cilindro
        //     pasa a estar DENTRO: el estado se calcula desde el historial, no
        //     hace falta actualizar la tabla `cilindros`.
        const { error } = await this.supabaseService.supabase
          .from('ingreso_cilindros')
          .insert([datosIngreso]);

        if (error) throw error;

        // Los cilindros que presta un proveedor pasan a ser propiedad de ELECTRAMETAL
        if (this.propiedad === 'Proveedor') {
          await this.pasarCilindrosAElectrametal(series);
        }

        await this.mostrarAlerta('¡Éxito!', 'El ingreso de cilindros se ha registrado correctamente.');
        this.limpiarFormulario();
      }

    } catch (err: any) {
      console.error('Error al guardar en Supabase:', err);
      const mensajeError = err.message || err.error_description || 'Ocurrió un error inesperado al guardar.';
      await this.mostrarAlerta('Error de Guardado', `No se pudo registrar en la base de datos:\n${mensajeError}`);
    } finally {
      this.cargando = false;
      this.cdRef.detectChanges();
    }
  }

  /**
   * Cuando el ingreso es de un Proveedor, los cilindros que presta pasan a ser
   * propiedad de ELECTRAMETAL: se cambia su dueño en el inventario para que, al
   * prestarlos a un cliente, salgan como propiedad de ELECTRAMETAL.
   */
  private async pasarCilindrosAElectrametal(series: string[]) {
    try {
      const { data: electrametal, error: errEle } = await this.supabaseService.supabase
        .from('clientes')
        .select('id')
        .eq('num_documento', this.rucProveedor)
        .limit(1)
        .maybeSingle();

      if (errEle || !electrametal) {
        throw errEle || new Error('No se encontró a ELECTRAMETAL en la tabla de clientes.');
      }

      for (const serie of series) {
        const { error } = await this.supabaseService.supabase
          .from('cilindros')
          .update({ cliente_id: electrametal.id })
          .ilike('numero_serie', this.escaparIlike(serie));

        if (error) throw error;
      }
    } catch (err: any) {
      console.error('Error al pasar los cilindros a ELECTRAMETAL:', err);
      await this.mostrarAlerta(
        'Atención',
        `El ingreso se guardó, pero no se pudo cambiar el dueño de los cilindros a ELECTRAMETAL.\n\nDetalle: ${err?.message || err}`
      );
    }
  }

  limpiarFormulario() {
    this.listaCilindros = [];
    this.observacion = '';
    this.cilindroEncontrado = null;
    this.serieActual = '';
    this.metodoIdentificacion = 'manual';
    this.trazaIAActual = null;
    this.cargarMovimientosEntidad();
  }

  // ===== RANGO DE FECHAS: INGRESOS Y DEVOLUCIONES DE LA ENTIDAD =====

  private sumarDias(fecha: Date, dias: number): Date {
    const d = new Date(fecha);
    d.setDate(d.getDate() + dias);
    return d;
  }

  // Fecha local en formato AAAA-MM-DD (el que usa el selector de fecha)
  private fechaISO(fecha: Date): string {
    const mes = String(fecha.getMonth() + 1).padStart(2, '0');
    const dia = String(fecha.getDate()).padStart(2, '0');
    return `${fecha.getFullYear()}-${mes}-${dia}`;
  }

  alCambiarRangoFechas() {
    this.cargarMovimientosEntidad();
  }

  /**
   * Al elegir el cliente (o proveedor) busca sus ingresos dentro del rango de fechas y
   * los separa por tipo de gas. Cada tipo de gas lleva su propia lista de series.
   * Los ingresos con estado DEVOLUCION forman el bloque rojo de cilindros devueltos.
   */
  async cargarMovimientosEntidad() {
    const consulta = ++this.consultaMovimientos;

    this.gruposIngresos = [];
    this.gruposDevueltos = [];
    this.totalIngresos = 0;
    this.totalDevueltos = 0;

    if (this.propiedad === 'ELECTRAMETAL' || !this.entidadSeleccionadaId) {
      this.cargandoMovimientos = false;
      this.cdRef.detectChanges();
      return;
    }

    if (!this.fechaInicio || !this.fechaFin) return;

    if (this.fechaInicio > this.fechaFin) {
      this.mostrarToast('La fecha "Desde" no puede ser mayor que la fecha "Hasta".', 'warning');
      return;
    }

    this.cargandoMovimientos = true;
    this.cdRef.detectChanges();

    try {
      const desde = new Date(`${this.fechaInicio}T00:00:00`).toISOString();
      const hasta = new Date(`${this.fechaFin}T23:59:59.999`).toISOString();

      const { data, error } = await this.supabaseService.supabase
        .from('ingreso_cilindros')
        .select('id, created_at, estado, almacen_id, cilindros_ingresados')
        .eq('cliente_id', this.entidadSeleccionadaId)
        .gte('created_at', desde)
        .lte('created_at', hasta)
        .order('created_at', { ascending: false })
        .limit(500);

      // Si mientras tanto se eligió otra entidad u otro rango, se descarta esta respuesta
      if (consulta !== this.consultaMovimientos) return;
      if (error) throw error;

      const ingresos: { serie: string; gas: string; fecha: string; almacen: string }[] = [];
      const devueltos: { serie: string; gas: string; fecha: string; almacen: string }[] = [];

      (data || []).forEach((fila: any) => {
        let lista: any = fila.cilindros_ingresados;
        if (typeof lista === 'string') {
          try { lista = JSON.parse(lista); } catch { lista = []; }
        }
        if (!Array.isArray(lista)) return;

        const almacen = this.listaAlmacenes.find((a: any) => a.id === fila.almacen_id)?.nombre || '';
        const esDevolucion = String(fila.estado || '').toUpperCase() === 'DEVOLUCION';

        lista.forEach((c: any) => {
          const serie = normalizarSerie(c?.numero_serie ?? c?.numeroSerie ?? c?.serie ?? (typeof c === 'string' ? c : ''));
          if (!serie) return;
          const gas = String(c?.tipo_gas ?? c?.tipoGas ?? '').trim().toUpperCase() || 'SIN REGISTRAR';
          const item = { serie, gas, fecha: fila.created_at, almacen };
          ingresos.push(item);
          if (esDevolucion) devueltos.push(item);
        });
      });

      this.gruposIngresos = this.agruparPorGas(ingresos);
      this.gruposDevueltos = this.agruparPorGas(devueltos);
      this.totalIngresos = this.gruposIngresos.reduce((t, g) => t + g.items.length, 0);
      this.totalDevueltos = this.gruposDevueltos.reduce((t, g) => t + g.items.length, 0);
    } catch (err: any) {
      if (consulta !== this.consultaMovimientos) return;
      console.error('Error al cargar los ingresos y devoluciones de la entidad:', err);
      this.mostrarToast('No se pudieron cargar los ingresos y devoluciones del rango.', 'danger');
    } finally {
      if (consulta === this.consultaMovimientos) {
        this.cargandoMovimientos = false;
        this.cdRef.detectChanges();
      }
    }
  }

  // Un grupo por tipo de gas; dentro de cada uno, cada serie aparece una sola vez (con su movimiento más reciente)
  private agruparPorGas(filas: { serie: string; gas: string; fecha: string; almacen: string }[]) {
    const porGas = new Map<string, Map<string, { serie: string; fecha: string; almacen: string }>>();

    filas.forEach(f => {
      const series = porGas.get(f.gas) || new Map();
      const previo = series.get(f.serie);
      if (!previo || f.fecha > previo.fecha) {
        series.set(f.serie, { serie: f.serie, fecha: f.fecha, almacen: f.almacen });
      }
      porGas.set(f.gas, series);
    });

    return Array.from(porGas.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([gas, series]) => ({
        gas,
        items: Array.from(series.values()).sort((a, b) => b.fecha.localeCompare(a.fecha))
      }));
  }

  private async mostrarToast(mensaje: string, color: string = 'primary') {
    const toast = await this.toastCtrl.create({
      message: mensaje,
      duration: 2500,
      color: color,
      position: 'bottom'
    });
    await toast.present();
  }

  private searchTimeout: any;

  // Detecta cambios en el input en tiempo real
  onInputCodigo(event: any) {
    const valor = event.detail.value || '';
    this.metodoIdentificacion = 'manual';
    this.trazaIAActual = null;

    // Limpia el temporizador previo si sigue escribiendo
    if (this.searchTimeout) {
      clearTimeout(this.searchTimeout);
    }

    // Espera 400ms después de que termine de escribir para ejecutar la búsqueda en Supabase
    if (valor.trim().length >= 3) { // Puedes ajustar la longitud mínima según tus códigos
      this.searchTimeout = setTimeout(() => {
        this.buscarCilindroPorSerie();
      }, 400);
    }
  }


  // Variables para el modal y filtro
  modalAbierto: boolean = false;
  entidadesFiltradas: any[] = [];

  // Abre el modal e inicializa la lista filtrada
  abrirModalBuscador() {
    this.entidadesFiltradas = [...this.listaEntidades];
    this.modalAbierto = true;
  }

  // Cierra el modal
  cerrarModalBuscador() {
    this.modalAbierto = false;
  }

  filtrarEntidades(event: any) {
    const termino = (event?.target?.value || '').toLowerCase().trim();

    if (!termino) {
      this.entidadesFiltradas = [...this.listaEntidades];
      return;
    }

    this.entidadesFiltradas = this.listaEntidades.filter(ent => {
      const nombre = String(ent.razon_social || ent.nombre_razon_social || ent.nombres || ent.nombre || '').toLowerCase();
      const doc = String(ent.ruc || ent.dni || ent.num_documento || ent.numero_documento || '').toLowerCase();
      return nombre.includes(termino) || doc.includes(termino);
    });
  }
  // Guarda la entidad seleccionada y cierra el modal
  seleccionarEntidadModal(entidad: any) {
    this.entidadSeleccionadaId = entidad.id;
    this.modalAbierto = false;
    this.cargarMovimientosEntidad();
  }

  // Muestra el nombre formateado en el input principal
  obtenerNombreEntidadSeleccionada(): string {
    if (!this.entidadSeleccionadaId) return '';
    const seleccionada = this.listaEntidades.find(e => e.id === this.entidadSeleccionadaId);
    if (!seleccionada) return '';

    const nombre = seleccionada.razon_social || seleccionada.nombre_razon_social || seleccionada.nombres || seleccionada.nombre || '';
    const doc = seleccionada.ruc || seleccionada.dni || seleccionada.num_documento || seleccionada.numero_documento || '';

    return doc ? `${nombre.toUpperCase()} (${doc})` : nombre.toUpperCase();
  }


  irAHistorialIngresos() {
    // Reemplaza 'historial-ingresos' por la ruta registrada en app.routes.ts
    this.router.navigate(['/historial-ingresos']);
  }
}