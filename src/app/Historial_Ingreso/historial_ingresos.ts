import { Component, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { NavController, AlertController, ToastController, ActionSheetController } from '@ionic/angular';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Printer } from '@capgo/capacitor-printer';

import {
  IonHeader,
  IonToolbar,
  IonButtons,
  IonButton,
  IonIcon,
  IonTitle,
  IonContent,
  IonRefresher,
  IonRefresherContent,
  IonSpinner,
  IonModal,
  IonSearchbar,
  IonFooter
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  arrowBackOutline,
  timeOutline,
  createOutline,
  trashOutline,
  searchOutline,
  addCircleOutline,
  checkmarkDoneOutline, documentTextOutline, printOutline, barcodeOutline, checkmarkCircle, ellipseOutline, closeOutline, calendarOutline, locationOutline, businessOutline, personOutline, flaskOutline, chevronForwardOutline, documentOutline, readerOutline } from 'ionicons/icons';

import JsBarcode from 'jsbarcode';
import { SupabaseService } from '../services/supabase';
import { normalizarSerie } from '../services/cilindro-estado';

@Component({
  selector: 'app-historial-ingresos',
  templateUrl: './historial_ingresos.html',
  styleUrls: ['./historial_ingresos.scss'],
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonButton,
    IonIcon,
    IonTitle,
    IonContent,
    IonRefresher,
    IonRefresherContent,
    IonSpinner,
    IonModal,
    IonSearchbar,
    IonFooter
  ]
})
export class HistorialIngresosPage {
  listaIngresos: any[] = [];
  listaIngresosFiltrada: any[] = [];
  terminoBusqueda: string = '';
  cargando: boolean = false;

  // Mapa id -> nombre de almacén, cargado aparte para no depender de una FK/join
  mapaAlmacenes: { [id: number]: string } = {};
  listaAlmacenes: any[] = [];

  // Fecha (ms) del ÚLTIMO movimiento de cada serie, leída de los historiales:
  // la última salida (salida_cilindros) y el último recojo (recojos). Un
  // cilindro está fuera cuando su última salida es MÁS NUEVA que su último
  // ingreso y su último recojo. No depende de la tabla `cilindros`, así que
  // funciona también con salidas registradas antes.
  ultimaSalidaPorSerie: Map<string, number> = new Map();
  ultimoRecojoPorSerie: Map<string, number> = new Map();

  // id del registro de ingreso -> cilindros que se muestran en él. Cada serie
  // aparece UNA sola vez: en su ingreso más reciente y solo si está en planta.
  visiblesPorId: Map<any, any[]> = new Map();

  // RUC -> razón social ACTUAL de los proveedores (para no mostrar el nombre copiado en Clientes)
  nombreActualPorRuc: Map<string, string> = new Map();

  // --- Detalle / Modal ---
  modalDetalleAbierto: boolean = false;
  itemSeleccionado: any = null;

  // Código de barras de cada serie del detalle (serie -> imagen) y propietario tal como está registrado en el cilindro
  codigoPorSerie: { [serie: string]: string } = {};
  propietarioPorSerie: { [serie: string]: { nombre: string; documento: string } } = {};

  // --- Imprimir códigos de barras en bloques (aparte del detalle de ingreso) ---
  modalBloquesAbierto: boolean = false;
  bloques: { serie: string; gas: string; capacidad: string; fecha: any; seleccionado: boolean }[] = [];
  bloquesFiltrados: { serie: string; gas: string; capacidad: string; fecha: any; seleccionado: boolean }[] = [];
  filtroBloques: string = '';
  generandoBloques: boolean = false;

  constructor(
    private supabaseService: SupabaseService,
    private navCtrl: NavController,
    private alertController: AlertController,
    private toastCtrl: ToastController,
    private actionSheetCtrl: ActionSheetController,
    private cdRef: ChangeDetectorRef,
    private router: Router
  ) {
    addIcons({calendarOutline,locationOutline,businessOutline,personOutline,flaskOutline,chevronForwardOutline,documentOutline,readerOutline,barcodeOutline,checkmarkCircle,ellipseOutline,closeOutline,printOutline,arrowBackOutline,documentTextOutline,searchOutline,createOutline,trashOutline,addCircleOutline,checkmarkDoneOutline,timeOutline});
  }

  ionViewWillEnter() {
    this.cargarHistorial();
  }

  /**
   * Razón social ACTUAL de los proveedores según su RUC, leída de la tabla proveedores.
   * Así no se muestra el nombre viejo que quedó copiado en clientes.
   */
  private async nombresActualesPorRuc(sb: any, rucs: string[]): Promise<Map<string, string>> {
    const mapa = new Map<string, string>();
    const lista = Array.from(new Set((rucs || []).map(r => String(r || '').trim()).filter(r => r.length === 11)));
    if (lista.length === 0) return mapa;
    try {
      const { data, error } = await sb.from('proveedores').select('ruc, razon_social').in('ruc', lista);
      if (error) {
        console.error('No se pudo leer proveedores:', error);
        return mapa;
      }
      (data || []).forEach((p: any) => {
        if (p?.ruc && p?.razon_social) mapa.set(String(p.ruc).trim(), String(p.razon_social).toUpperCase());
      });
    } catch (err) {
      console.error('Error inesperado al leer proveedores:', err);
    }
    return mapa;
  }

  async cargarAlmacenes() {
    try {
      const { data, error } = await this.supabaseService.supabase
        .from('almacenes')
        .select('id, nombre')
        .order('nombre', { ascending: true });

      if (error) {
        console.error('Error al obtener almacenes:', error);
        return;
      }

      this.listaAlmacenes = data || [];
      this.mapaAlmacenes = {};
      this.listaAlmacenes.forEach((alm: any) => {
        this.mapaAlmacenes[alm.id] = alm.nombre;
      });
    } catch (err) {
      console.error('Error inesperado al cargar almacenes:', err);
    }
  }

  /**
   * Lee de los historiales la fecha de la última salida y del último recojo de
   * cada serie. Así, en cuanto un cilindro tiene una salida más reciente que
   * su ingreso, deja de mostrarse aquí (ya vive en el historial de salidas /
   * lista de recojo), y cuando se recoge y vuelve a ingresar, reaparece.
   */
  async cargarMovimientosDeSalida() {
    const salidas = new Map<string, number>();
    const recojos = new Map<string, number>();

    const guardarMax = (mapa: Map<string, number>, serie: string, fecha: number) => {
      if (!serie || isNaN(fecha)) return;
      const previa = mapa.get(serie);
      if (previa === undefined || fecha > previa) mapa.set(serie, fecha);
    };

    try {
      const { data, error } = await this.supabaseService.supabase
        .from('salida_cilindros')
        .select('created_at, cilindros_egresados')
        .order('created_at', { ascending: false })
        .limit(1000);

      if (error) {
        console.error('Error al leer salida_cilindros:', error);
      } else {
        (data || []).forEach((fila: any) => {
          const fecha = Date.parse(fila.created_at);
          let lista: any = fila.cilindros_egresados;
          if (typeof lista === 'string') {
            try { lista = JSON.parse(lista); } catch { lista = []; }
          }
          if (!Array.isArray(lista)) return;
          lista.forEach((c: any) =>
            guardarMax(salidas, normalizarSerie(c?.numero_serie ?? c?.numeroSerie ?? c?.serie), fecha)
          );
        });
      }
    } catch (err) {
      console.error('Error inesperado al leer las salidas:', err);
    }

    try {
      const { data, error } = await this.supabaseService.supabase
        .from('recojos')
        .select('codigo_qr, fecha_recojo')
        .order('fecha_recojo', { ascending: false })
        .limit(1000);

      if (error) {
        console.error('Error al leer recojos:', error);
      } else {
        (data || []).forEach((fila: any) =>
          guardarMax(recojos, normalizarSerie(fila.codigo_qr), Date.parse(fila.fecha_recojo))
        );
      }
    } catch (err) {
      console.error('Error inesperado al leer los recojos:', err);
    }

    this.ultimaSalidaPorSerie = salidas;
    this.ultimoRecojoPorSerie = recojos;
  }

  /**
   * Recalcula qué cilindros se muestran en cada registro. Los registros vienen
   * ordenados del más reciente al más antiguo, así que cada serie se asigna a
   * su ingreso MÁS RECIENTE y no se repite en los anteriores (sin duplicados,
   * aunque el cilindro haya ingresado varias veces). Y se oculta si tiene una
   * salida posterior a ese ingreso (y a su último recojo): ya salió.
   */
  private recalcularVisibles() {
    const asignadas = new Set<string>();
    const mapa = new Map<any, any[]>();

    for (const item of this.listaIngresos) {
      const fechaIngreso = Date.parse(item?.created_at) || 0;
      const lista: any[] = Array.isArray(item?.cilindros_ingresados) ? item.cilindros_ingresados : [];

      const visibles = lista.filter((c: any) => {
        const serie = normalizarSerie(c.numero_serie || c.numeroSerie || c.serie);
        if (!serie || asignadas.has(serie)) return false;
        asignadas.add(serie);

        const ultimaSalida = this.ultimaSalidaPorSerie.get(serie) ?? 0;
        const ultimoRecojo = this.ultimoRecojoPorSerie.get(serie) ?? 0;
        const yaSalio = ultimaSalida > Math.max(fechaIngreso, ultimoRecojo);
        return !yaSalio;
      });

      mapa.set(item.id, visibles);
    }

    this.visiblesPorId = mapa;
  }

  /**
   * Cilindros de un registro de ingreso que están actualmente en planta y
   * cuyo ingreso más reciente es este registro. Es lo que se muestra en las
   * tarjetas de este historial.
   */
  cilindrosVisibles(item: any): any[] {
    return this.visiblesPorId.get(item?.id) || [];
  }

  // Capacidad de cada serie según el Registro de Cilindros (clave: serie normalizada)
  private capacidadPorSerie: { [serie: string]: string } = {};

  /** Capacidad del cilindro tal como está en el Registro de Cilindros ('' si no tiene). */
  capacidadDe(cil: any): string {
    return this.capacidadPorSerie[normalizarSerie(this.serieDe(cil))] || '';
  }

  // La serie puede estar en el registro con otras mayúsculas/minúsculas: se prueban las variantes
  private variantesDeSerie(series: string[]): string[] {
    const todas = new Set<string>();
    series.forEach(s => {
      todas.add(s);
      todas.add(s.toUpperCase());
      todas.add(s.toLowerCase());
    });
    return Array.from(todas);
  }

  // Trae del Registro de Cilindros la capacidad de todos los cilindros que se muestran
  private async cargarCapacidades() {
    const series = new Set<string>();
    this.listaIngresos.forEach((item: any) =>
      this.cilindrosVisibles(item).forEach(c => {
        const serie = this.serieDe(c);
        if (serie) series.add(serie);
      })
    );

    const mapa: { [serie: string]: string } = {};
    if (series.size > 0) {
      try {
        const { data, error } = await this.supabaseService.supabase
          .from('cilindros')
          .select('numero_serie, tipo_gas, contenido, unidad_medida')
          .in('numero_serie', this.variantesDeSerie(Array.from(series)));

        if (error) {
          console.error('Error al consultar la capacidad de los cilindros:', error);
        } else {
          (data || []).forEach((fila: any) => {
            const texto = this.textoCapacidad(fila);
            if (texto) mapa[normalizarSerie(fila.numero_serie)] = texto;
          });
        }
      } catch (err) {
        console.error('Error inesperado al consultar la capacidad:', err);
      }
    }

    this.capacidadPorSerie = mapa;
  }

  async cargarHistorial() {
    this.cargando = true;
    this.cdRef.detectChanges();

    try {
      // Cargamos los almacenes y las series que están fuera de planta en paralelo,
      // sin depender de un join/FK
      await Promise.all([
        this.cargarAlmacenes(),
        this.cargarMovimientosDeSalida()
      ]);

      const { data, error } = await this.supabaseService.supabase
        .from('ingreso_cilindros')
        .select(`
          id,
          created_at,
          propiedad,
          estado,
          almacen_id,
          observacion,
          cilindros_ingresados,
          cliente_id,
          clientes:cliente_id (
            id,
            nombre_razon_social,
            num_documento,
            tipo_documento
          )
        `)
        .order('created_at', { ascending: false })
        .limit(20);

      if (error) {
        console.error('Error al obtener ingresos:', error);
        this.listaIngresos = [];
      } else {
        this.listaIngresos = data || [];
      }

      this.nombreActualPorRuc = await this.nombresActualesPorRuc(
        this.supabaseService.supabase,
        this.listaIngresos.map((i: any) => String(i?.clientes?.num_documento || ''))
      );

      this.recalcularVisibles();
      await this.cargarCapacidades();
      this.aplicarFiltro();
    } catch (err) {
      console.error('Error inesperado:', err);
      this.listaIngresos = [];
      this.listaIngresosFiltrada = [];
      this.visiblesPorId = new Map();
    } finally {
      this.cargando = false;
      this.cdRef.detectChanges();
    }
  }

  // --- Buscador ---
  filtrarHistorial(event: any) {
    this.terminoBusqueda = (event?.detail?.value || '').toString();
    this.aplicarFiltro();
  }

  aplicarFiltro() {
    const termino = this.terminoBusqueda.toLowerCase().trim();

    // Solo se muestran registros que aún tengan al menos un cilindro en
    // planta; los que ya salieron por completo viven en el historial de
    // salidas / lista de recojo.
    const conCilindrosActivos = this.listaIngresos.filter(
      (item: any) => this.cilindrosVisibles(item).length > 0
    );

    if (!termino) {
      this.listaIngresosFiltrada = conCilindrosActivos;
      this.cdRef.detectChanges();
      return;
    }

    this.listaIngresosFiltrada = conCilindrosActivos.filter((item: any) => {
      const entidad = this.obtenerNombreEntidad(item).toLowerCase();
      const almacen = this.obtenerNombreAlmacen(item).toLowerCase();
      const estado = String(item.estado || item.motivo || '').toLowerCase();
      const propiedad = String(item.propiedad || '').toLowerCase();
      const observacion = String(item.observacion || item.observaciones || '').toLowerCase();
      const series = this.cilindrosVisibles(item)
        .map((c: any) => String(c.numero_serie || c.numeroSerie || c.serie || '').toLowerCase())
        .join(' ');

      return entidad.includes(termino) ||
        almacen.includes(termino) ||
        estado.includes(termino) ||
        propiedad.includes(termino) ||
        observacion.includes(termino) ||
        series.includes(termino);
    });

    this.cdRef.detectChanges();
  }

  obtenerNombreEntidad(item: any): string {
    if (item.propiedad === 'ELECTRAMETAL') {
      return 'ELECTRAMETAL NORPERU SAC';
    }

    // Si la entidad es un proveedor, se usa su nombre actual de la tabla proveedores
    const actual = this.nombreActualPorRuc.get(String(item?.clientes?.num_documento || '').trim());
    if (actual) return actual;

    if (item.clientes && item.clientes.nombre_razon_social) {
      return item.clientes.nombre_razon_social.toUpperCase();
    }

    if (item.propiedad === 'Proveedor') {
      return 'PROVEEDOR NO REGISTRADO';
    }

    return 'ENTIDAD NO REGISTRADA';
  }

  // Documento (RUC/DNI) de la entidad, si existe
  obtenerDocumentoEntidad(item: any): string {
    if (item?.clientes?.num_documento) {
      return item.clientes.num_documento;
    }
    return '';
  }

  // Color de la tarjeta según el motivo / estado del ingreso
  claseEstado(item: any): string {
    const t = String(item?.motivo || item?.estado || '').toLowerCase();
    if (t.includes('vac')) return 'est-vacio';
    if (t.includes('llen')) return 'est-lleno';
    if (t.includes('devol')) return 'est-devol';
    return 'est-otro';
  }

  // Origen / almacén donde quedó registrado el ingreso
  obtenerNombreAlmacen(item: any): string {
    if (item?.almacen_id && this.mapaAlmacenes[item.almacen_id]) {
      return this.mapaAlmacenes[item.almacen_id];
    }
    return item?.almacen_id ? `Almacén #${item.almacen_id}` : 'No especificado';
  }

  // Abre el modal con el detalle completo del registro
  verDetalle(item: any) {
    this.itemSeleccionado = item;
    this.codigoPorSerie = {};
    this.propietarioPorSerie = {};
    this.modalDetalleAbierto = true;
    this.prepararCodigos(item);
  }

  cerrarDetalle() {
    this.modalDetalleAbierto = false;
    this.itemSeleccionado = null;
  }

  // ===================== CÓDIGO DE BARRAS DE CADA CILINDRO =====================

  /**
   * Genera la etiqueta del cilindro como imagen: el propietario y la capacidad arriba y, debajo,
   * el código de barras (CODE128) con el número de serie. El código codifica solo la serie. La
   * misma imagen se usa en la vista previa y al imprimir.
   */
  private crearEtiqueta(serie: string, propietario: string, capacidad: string = ''): string {
    const codigo = document.createElement('canvas');
    JsBarcode(codigo, serie, {
      format: 'CODE128',
      width: 3,
      height: 80,
      displayValue: true,
      fontSize: 20,
      margin: 10,
      background: '#ffffff',
      lineColor: '#000000'
    });

    const nombre = (propietario || '').trim();
    const cap = (capacidad || '').trim();
    if (!nombre && !cap) return codigo.toDataURL('image/png');

    const ancho = Math.max(codigo.width, 380);
    const fuente = 'bold 24px Arial, sans-serif';
    const fuenteCapacidad = 'bold 22px Arial, sans-serif';
    const altoLinea = 28;

    const medidor = document.createElement('canvas').getContext('2d')!;
    medidor.font = fuente;
    const lineas = nombre ? this.partirTexto(medidor, nombre, ancho - 20) : [];

    const altoNombre = lineas.length * altoLinea;
    const altoCapacidad = cap ? altoLinea : 0;
    const altoTexto = altoNombre + altoCapacidad + 10;
    const etiqueta = document.createElement('canvas');
    etiqueta.width = ancho;
    etiqueta.height = altoTexto + codigo.height;
    const ctx = etiqueta.getContext('2d')!;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, ancho, etiqueta.height);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#000000';
    ctx.font = fuente;
    lineas.forEach((linea, i) => ctx.fillText(linea, ancho / 2, 8 + i * altoLinea));

    if (cap) {
      ctx.font = fuenteCapacidad;
      ctx.fillText(`Capacidad: ${cap}`, ancho / 2, 8 + altoNombre);
    }

    ctx.drawImage(codigo, (ancho - codigo.width) / 2, altoTexto);
    return etiqueta.toDataURL('image/png');
  }

  // Parte un texto en varias líneas para que quepa en el ancho indicado
  private partirTexto(ctx: CanvasRenderingContext2D, texto: string, anchoMax: number): string[] {
    const palabras = texto.split(/\s+/).filter(p => p.length > 0);
    const lineas: string[] = [];
    let actual = '';

    for (const palabra of palabras) {
      const prueba = actual ? `${actual} ${palabra}` : palabra;
      if (ctx.measureText(prueba).width <= anchoMax || !actual) {
        actual = prueba;
      } else {
        lineas.push(actual);
        actual = palabra;
      }
    }
    if (actual) lineas.push(actual);

    return lineas.length ? lineas : [texto];
  }

  // ===================== CÓDIGOS DE BARRAS EN BLOQUES =====================

  /** Abre la lista de todas las series en planta para elegir cuáles imprimir juntas. */
  abrirBloques() {
    const vistas = new Set<string>();
    const lista: { serie: string; gas: string; capacidad: string; fecha: any; seleccionado: boolean }[] = [];
    this.listaIngresos.forEach((item: any) =>
      this.cilindrosVisibles(item).forEach((c: any) => {
        const serie = this.serieDe(c);
        const clave = normalizarSerie(serie);
        if (!serie || vistas.has(clave)) return;
        vistas.add(clave);
        lista.push({
          serie,
          gas: String(c.tipo_gas || c.tipoGas || ''),
          capacidad: this.capacidadDe(c),
          fecha: item.created_at,
          seleccionado: false
        });
      })
    );
    this.bloques = lista;
    this.filtroBloques = '';
    this.filtrarBloques();
    this.modalBloquesAbierto = true;
  }

  cerrarBloques() {
    this.modalBloquesAbierto = false;
  }

  filtrarBloques(event?: any) {
    if (event) this.filtroBloques = (event?.detail?.value || '').toString();
    const t = this.filtroBloques.toLowerCase().trim();
    this.bloquesFiltrados = !t
      ? [...this.bloques]
      : this.bloques.filter(b => b.serie.toLowerCase().includes(t) || b.gas.toLowerCase().includes(t));
  }

  get bloquesSeleccionados() {
    return this.bloques.filter(b => b.seleccionado);
  }

  get todosFiltradosMarcados(): boolean {
    return this.bloquesFiltrados.length > 0 && this.bloquesFiltrados.every(b => b.seleccionado);
  }

  alternarTodosBloques() {
    const marcar = !this.todosFiltradosMarcados;
    this.bloquesFiltrados.forEach(b => b.seleccionado = marcar);
  }

  /** Genera las etiquetas (propietario + capacidad + código de barras) de las series elegidas y las imprime juntas. */
  async imprimirBloques() {
    const series = this.bloquesSeleccionados.map(b => b.serie);
    if (series.length === 0) return;

    this.generandoBloques = true;
    this.cdRef.detectChanges();
    try {
      const registrados = new Map<string, { serie: string; nombre: string; capacidad: string; ruc: string }>();
      try {
        const { data, error } = await this.supabaseService.supabase
          .from('cilindros')
          .select('numero_serie, tipo_gas, contenido, unidad_medida, clientes ( nombre_razon_social, num_documento )')
          .in('numero_serie', this.variantesDeSerie(series));
        if (error) {
          console.error('Error al consultar propietarios de los cilindros:', error);
        } else {
          (data || []).forEach((fila: any) => {
            const cli = Array.isArray(fila.clientes) ? fila.clientes[0] : fila.clientes;
            registrados.set(normalizarSerie(fila.numero_serie), {
              serie: String(fila.numero_serie).trim(),
              nombre: (cli?.nombre_razon_social || '').toUpperCase(),
              capacidad: this.textoCapacidad(fila),
              ruc: String(cli?.num_documento || '').trim()
            });
          });

          // Si el propietario es un proveedor, se muestra su nombre ACTUAL
          const actuales = await this.nombresActualesPorRuc(this.supabaseService.supabase, Array.from(registrados.values()).map(r => r.ruc));
          registrados.forEach(r => { const n = actuales.get(r.ruc); if (n) r.nombre = n; });
        }
      } catch (err) {
        console.error('Error inesperado al consultar propietarios:', err);
      }

      const imagenes: string[] = [];
      for (const serie of series) {
        const reg = registrados.get(normalizarSerie(serie));
        try {
          imagenes.push(this.crearEtiqueta(reg?.serie || serie, reg?.nombre || '', reg?.capacidad || ''));
        } catch (err) {
          console.error('No se pudo generar el código de barras de la serie', serie, err);
        }
      }
      if (imagenes.length) await this.imprimirEtiquetas(imagenes);
    } finally {
      this.generandoBloques = false;
      this.cdRef.detectChanges();
    }
  }

  // ===================== IMPRIMIR =====================

  imprimirCodigo(cil: any) {
    const imagen = this.codigoDe(cil);
    if (imagen) this.imprimirEtiquetas([imagen]);
  }

  imprimirTodos() {
    const imagenes = this.cilindrosVisibles(this.itemSeleccionado)
      .map(c => this.codigoDe(c))
      .filter(img => !!img);
    if (imagenes.length) this.imprimirEtiquetas(imagenes);
  }

  // Ancho de la etiqueta en milímetros. Cámbialo al ancho de tu impresora/etiqueta
  // (por ejemplo 58, 50 o 40). El alto se calcula solo según la imagen.
  private readonly ANCHO_ETIQUETA_MM = 70;

  // Abre el diálogo de impresión con una etiqueta por página. La página mide
  // exactamente lo mismo que la etiqueta (sin hoja completa ni márgenes).
  private async imprimirEtiquetas(imagenes: string[]) {
    // Se miden las imágenes para calcular el alto exacto de cada página
    const medidas = await Promise.all(imagenes.map(src => new Promise<{ w: number; h: number }>(resolve => {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => resolve({ w: 420, h: 200 });
      img.src = src;
    })));

    const ancho = this.ANCHO_ETIQUETA_MM;
    const altos = medidas.map(m => +(ancho * m.h / m.w).toFixed(2));

    // En el celular (APK) window.print() no funciona: se arma un PDF y se ofrece imprimir o guardar
    if (Capacitor.isNativePlatform()) {
      await this.imprimirEnCelular(imagenes, ancho, altos);
      return;
    }

    const estilosPagina = altos.map((alto, i) =>
      `@page p${i} { size: ${ancho}mm ${alto}mm; margin: 0; }
       .e${i} { page: p${i}; width: ${ancho}mm; height: ${alto}mm; }`
    ).join('\n');

    const etiquetas = imagenes.map((src, i) => `<div class="etiqueta e${i}"><img src="${src}"></div>`).join('');

    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    document.body.appendChild(iframe);

    const ventana = iframe.contentWindow;
    const doc = ventana?.document;
    if (!ventana || !doc) {
      iframe.remove();
      return;
    }

    doc.open();
    doc.write(`<html><head><title>Códigos de barras</title><style>
      @page { size: ${ancho}mm ${altos[0]}mm; margin: 0; }
      html, body { margin: 0; padding: 0; }
      .etiqueta { overflow: hidden; page-break-after: always; break-after: page; }
      .etiqueta:last-child { page-break-after: auto; break-after: auto; }
      img { display: block; width: 100%; height: 100%; }
      ${estilosPagina}
    </style></head><body>${etiquetas}</body></html>`);
    doc.close();

    const lanzar = () => {
      ventana.onafterprint = () => iframe.remove();
      ventana.focus();
      ventana.print();
      setTimeout(() => iframe.remove(), 60000);
    };

    // Se imprime cuando todas las imágenes ya cargaron
    const imgs = Array.from(doc.images);
    let pendientes = imgs.length;
    if (pendientes === 0) {
      lanzar();
      return;
    }
    imgs.forEach(img => {
      const listo = () => { if (--pendientes === 0) lanzar(); };
      if (img.complete) listo();
      else { img.onload = listo; img.onerror = listo; }
    });
  }

  // Celular: crea un PDF (una etiqueta por página) y deja elegir entre imprimir o guardar/compartir
  private async imprimirEnCelular(imagenes: string[], ancho: number, altos: number[]) {
    try {
      const { jsPDF } = await import('jspdf');
      const orientacion = (alto: number): 'landscape' | 'portrait' => (ancho > alto ? 'landscape' : 'portrait');

      const doc: any = new jsPDF({ unit: 'mm', format: [ancho, altos[0]], orientation: orientacion(altos[0]) });
      imagenes.forEach((src, i) => {
        if (i > 0) doc.addPage([ancho, altos[i]], orientacion(altos[i]));
        doc.addImage(src, 'PNG', 0, 0, ancho, altos[i]);
      });

      const base64 = String(doc.output('datauristring')).split(',')[1];
      const nombre = `Etiquetas_${Date.now()}.pdf`;
      const archivo = await Filesystem.writeFile({ path: nombre, data: base64, directory: Directory.Cache });

      const hoja = await this.actionSheetCtrl.create({
        header: 'Etiquetas en PDF',
        buttons: [
          {
            text: 'Imprimir (elegir impresora)',
            handler: () => { this.abrirImpresion(archivo.uri); }
          },
          {
            text: 'Guardar / compartir PDF',
            handler: () => { this.compartirPdf(archivo.uri, nombre); }
          },
          { text: 'Cancelar', role: 'cancel' }
        ]
      });
      await hoja.present();
    } catch (err: any) {
      this.avisar('No se pudo preparar el PDF: ' + (err?.message || err));
    }
  }

  private async abrirImpresion(uri: string) {
    try {
      await Printer.printPdf({ path: uri });
    } catch (err: any) {
      this.avisar('No se pudo abrir la impresión: ' + (err?.message || err));
    }
  }

  private async compartirPdf(uri: string, nombre: string) {
    try {
      await Share.share({ title: nombre, url: uri, dialogTitle: 'Guardar PDF' });
    } catch (err: any) {
      if (!/cancel/i.test(String(err?.message || err))) this.avisar('No se pudo compartir el PDF: ' + (err?.message || err));
    }
  }

  private async avisar(mensaje: string) {
    const toast = await this.toastCtrl.create({ message: mensaje, duration: 3200, color: 'danger', position: 'bottom' });
    await toast.present();
  }

  // Capacidad tal como se registra en Registro de Cilindros:
  // acetileno -> contenido en kg; demás gases -> contenido con su unidad (M3 / KG).
  private textoCapacidad(c: any): string {
    if (!c?.contenido) return '';
    const esAcetileno = String(c.tipo_gas || '').toUpperCase() === 'ACETILENO';
    const unidad = esAcetileno ? 'kg' : (c.unidad_medida || '');
    return `${c.contenido} ${unidad}`.trim();
  }

  // Serie tal como viene en el registro de ingreso
  serieDe(cil: any): string {
    return String(cil?.numero_serie || cil?.numeroSerie || cil?.serie || '').trim();
  }

  codigoDe(cil: any): string {
    return this.codigoPorSerie[this.serieDe(cil)] || '';
  }

  propietarioDe(cil: any): string {
    return this.propietarioPorSerie[this.serieDe(cil)]?.nombre || 'PROPIETARIO NO REGISTRADO';
  }

  documentoDe(cil: any): string {
    return this.propietarioPorSerie[this.serieDe(cil)]?.documento || '';
  }

  /**
   * Genera el código de barras (CODE128) de cada serie del ingreso. Contiene SOLO el número
   * de serie (así el escáner de la app lo lee directo en Ingreso, Salida y el buscador del Home).
   * El propietario (razón social o nombre) se toma de como está registrado el cilindro
   * y se escribe encima del código de barras, tanto en la vista previa como al imprimir.
   */
  private async prepararCodigos(item: any) {
    const series = this.cilindrosVisibles(item).map(c => this.serieDe(c)).filter(s => !!s);
    if (series.length === 0) return;

    // 1) Propietario registrado en cada cilindro
    const registrados = new Map<string, { serie: string; nombre: string; documento: string; capacidad: string; ruc: string }>();
    try {
      const { data, error } = await this.supabaseService.supabase
        .from('cilindros')
        .select('numero_serie, tipo_gas, contenido, unidad_medida, clientes ( nombre_razon_social, tipo_documento, num_documento )')
        .in('numero_serie', this.variantesDeSerie(series));

      if (error) {
        console.error('Error al consultar propietarios de los cilindros:', error);
      } else {
        (data || []).forEach((fila: any) => {
          const cli = Array.isArray(fila.clientes) ? fila.clientes[0] : fila.clientes;
          registrados.set(normalizarSerie(fila.numero_serie), {
            serie: String(fila.numero_serie).trim(),
            nombre: (cli?.nombre_razon_social || '').toUpperCase(),
            documento: cli?.num_documento ? `${cli.tipo_documento || 'DOC'}: ${cli.num_documento}` : '',
            capacidad: this.textoCapacidad(fila),
            ruc: String(cli?.num_documento || '').trim()
          });
        });

        // Si el propietario es un proveedor, se muestra su nombre ACTUAL (no la copia guardada)
        const actuales = await this.nombresActualesPorRuc(this.supabaseService.supabase, Array.from(registrados.values()).map(r => r.ruc));
        registrados.forEach(r => { const n = actuales.get(r.ruc); if (n) r.nombre = n; });
      }
    } catch (err) {
      console.error('Error inesperado al consultar propietarios:', err);
    }

    // 2) Código de barras de cada serie
    const codigos: { [serie: string]: string } = {};
    const propietarios: { [serie: string]: { nombre: string; documento: string } } = {};

    for (const serie of series) {
      const reg = registrados.get(normalizarSerie(serie));
      if (reg) propietarios[serie] = { nombre: reg.nombre, documento: reg.documento };

      try {
        codigos[serie] = this.crearEtiqueta(
          reg?.serie || serie,
          reg?.nombre || '',
          reg?.capacidad || ''
        );
      } catch (err) {
        console.error('No se pudo generar el código de barras de la serie', serie, err);
      }
    }

    // Si ya se abrió otro detalle mientras tanto, no se pisa
    if (this.itemSeleccionado !== item) return;

    this.codigoPorSerie = codigos;
    this.propietarioPorSerie = propietarios;
    this.cdRef.detectChanges();
  }

  // --- Editar: abre el formulario completo de Ingreso con este registro cargado ---
  abrirEditar(item: any, event?: Event) {
    event?.stopPropagation();
    if (!item?.id) return;

    this.router.navigate(['/ingreso'], { queryParams: { editar: item.id } });
  }

  // --- Eliminar ---
  // Correos autorizados para eliminar registros de ingreso
  private readonly EMAILS_ADMIN: string[] = [
    'ruizericka78@gmail.com',
    'davidruizpolo.drp@gmail.com'   // <-- cambia por el correo de la segunda persona
  ].map(e => e.toLowerCase());

  async confirmarEliminar(item: any, event: Event) {
    event.stopPropagation();

    // Solo los usuarios autorizados pueden eliminar
    const { data } = await this.supabaseService.supabase.auth.getUser();
    const emailActual = (data?.user?.email || '').toLowerCase();

    if (!this.EMAILS_ADMIN.includes(emailActual)) {
      await this.mostrarAlerta('Acceso denegado', 'No tienes permiso para eliminar registros de ingreso.');
      return;
    }

    // Primer formulario: ¿estás seguro?
    const alert = await this.alertController.create({
      header: 'Eliminar registro',
      message: '¿Estás seguro que quieres eliminar este registro de ingreso?',
      buttons: [
        { text: 'No', role: 'cancel' },
        {
          text: 'Sí',
          role: 'destructive',
          handler: () => {
            this.segundaConfirmacion(item);
          }
        }
      ]
    });

    await alert.present();
  }

  // Segundo formulario: confirmar definitivamente
  private async segundaConfirmacion(item: any) {
    const alertConfirmar = await this.alertController.create({
      header: 'Confirmar',
      message: 'Esta acción no se puede deshacer. ¿Confirmas que quieres eliminar este registro de ingreso?',
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        {
          text: 'Confirmar',
          role: 'destructive',
          handler: () => this.eliminarIngreso(item)
        }
      ]
    });

    await alertConfirmar.present();
  }

  async eliminarIngreso(item: any) {
    try {
      const { error } = await this.supabaseService.supabase
        .from('ingreso_cilindros')
        .delete()
        .eq('id', item.id);

      if (error) throw error;

      await this.mostrarToast('Registro eliminado.', 'success');
      await this.cargarHistorial();
    } catch (err: any) {
      console.error('Error al eliminar:', err);
      await this.mostrarAlerta('Error', err.message || 'No se pudo eliminar el registro.');
    }
  }

  async mostrarAlerta(titulo: string, mensaje: string) {
    const alert = await this.alertController.create({
      header: titulo,
      message: mensaje,
      buttons: ['OK']
    });
    await alert.present();
  }

  private async mostrarToast(mensaje: string, color: string = 'primary') {
    const toast = await this.toastCtrl.create({
      message: mensaje,
      duration: 2200,
      color,
      position: 'bottom'
    });
    await toast.present();
  }

  regresar() {
    this.navCtrl.back();
  }
}