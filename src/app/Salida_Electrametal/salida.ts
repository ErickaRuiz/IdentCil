import { Component, ChangeDetectorRef, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { NavController, ToastController, AlertController } from '@ionic/angular';
import { SupabaseService } from '../services/supabase';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import { MENSAJE_ESCANER_DESCARGANDO, prepararEscanerQR } from '../services/escaner-qr';
import { IdentificacionFotoService } from '../services/identificacion-foto';
import { TrazaIA } from '../services/detector-cilindros';
import { normalizarSerie, obtenerEstado, cargarEstados, haSalido, EstadoCilindro } from '../services/cilindro-estado';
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
  IonSpinner,
  IonModal,
  IonList,
  IonSearchbar
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  arrowBackOutline,
  searchOutline,
  qrCodeOutline,
  trashOutline,
  checkmarkDoneOutline,
  checkmarkOutline,
  cameraOutline,
  flaskOutline,
  addCircleOutline,
  closeCircleOutline,
  chevronForwardOutline,
  timeOutline,
  exitOutline, locationSharp,
  businessOutline,
  personOutline, calendarOutline, personAddOutline, arrowForwardOutline, storefrontOutline, saveOutline,
  notificationsOutline, cashOutline, cardOutline } from 'ionicons/icons';

// De quién es el cilindro y cómo se llama el despacho según eso
type Propietario = 'ELECTRAMETAL' | 'CLIENTE';
// PROVEEDOR = envío de cilindros (de ELECTRAMETAL) al proveedor para llenado; DEVOLUCION_PROVEEDOR = cilindros del proveedor que se le devuelven
type TipoDespacho = 'ASIGNACION' | 'DEVOLUCION' | 'PROVEEDOR' | 'DEVOLUCION_PROVEEDOR';

const ESTADOS_DESPACHO: { valor: string; etiqueta: string }[] = [
  { valor: 'LLENO', etiqueta: 'LLENO' },
  { valor: 'VACIO', etiqueta: 'VACIO' },
  { valor: 'P.H.', etiqueta: 'Prueba Hidrostática (P.H.)' },
  { valor: 'CAMBIO_VALVULA', etiqueta: 'Cambio de Válvula' }
];

// Motivos al devolver cilindros que son del proveedor ('OTROS' pide una descripción manual)
const MOTIVOS_DEVOLUCION: { valor: string; etiqueta: string }[] = [
  { valor: 'DEVOLUCION', etiqueta: 'Devolución' },
  { valor: 'FUGA', etiqueta: 'Devolución por fuga' },
  { valor: 'OTROS', etiqueta: 'Otros' }
];

@Component({
  selector: 'app-salida',
  templateUrl: './salida.html',
  styleUrls: ['./salida.scss'],
  standalone: true,
  imports: [
    IonSearchbar, IonList,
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
export class SalidaPage implements OnInit {

  razonSocial: string = 'ELECTRAMETAL NORPERU SAC';
  rucProveedor: string = '20536193805';
  // Obligatorio: empieza vacío y hay que elegirlo (en Asignación se fija solo en LLENO)
  estado: string = '';

  serieActual: string = '';
  listaCilindros: any[] = [];
  cargando: boolean = false;

  // Cómo se identificó el cilindro que se está buscando ahora (foto, QR o a
  // mano) y, si fue por foto, la traza de la IA. Se guarda con cada cilindro.
  metodoIdentificacion: 'manual' | 'qr' | 'foto' = 'manual';
  trazaIAActual: TrazaIA | null = null;

  // Almacén de ORIGEN: ya NO se elige manualmente, se detecta al buscar el cilindro
  almacenId: number | null = null;
  // Persona que recoge los cilindros (reemplaza a la antigua "Observación") y su DNI
  personaRecojo: string = '';
  dniRecojo: string = '';
  listaAlmacenes: any[] = [];
  // Mapa id -> nombre de almacén, para resolver el origen sin depender de joins
  mapaAlmacenes: { [id: number]: string } = {};

  // Datos de origen detectados automáticamente al buscar el cilindro
  origenActualNombre: string = '';
  origenActualEntidadNombre: string = '';
  origenActualEntidadId: number | null = null;
  origenActualFecha: string | null = null;

  // Cliente/Empresa destino
  entidadSeleccionadaId: number | null = null;
  listaEntidades: any[] = [];

  // Tipo de destino: Cliente o Proveedor (son dos listas distintas)
  tipoDestino: 'CLIENTE' | 'PROVEEDOR' = 'CLIENTE';
  proveedorSeleccionadoId: any = null;
  listaProveedores: any[] = [];

  // Almacén al que se transfiere el cilindro (opcional, para movimientos entre almacenes)
  almacenDestinoId: number | null = null;

  // Selección temporal para asignarle un almacén "al vuelo" a un cilindro
  // que no tiene ninguno registrado (ni en cilindros ni en ingreso_cilindros)
  almacenAsignacionId: number | null = null;

  cilindroEncontrado: any = null;

  // Código de producto del cilindro buscado (tabla productos_codigos: mismo gas y capacidad)
  productoActual: { codigo: string; descripcion: string } | null = null;

  // Envío a proveedor (cilindros de ELECTRAMETAL): el estado es VACÍO automático para llenado;
  // opcionalmente también va para prueba hidrostática y/o cambio de válvula
  condicionesEnvio = { ph: false, valvula: false };

  // Devolución al proveedor (cilindros del proveedor): motivo obligatorio; 'OTROS' exige descripción manual
  readonly motivosDevolucion = MOTIVOS_DEVOLUCION;
  motivoDevolucion: string = '';
  motivoDetalle: string = '';

  // Modal buscador de cliente/empresa
  modalAbierto: boolean = false;
  entidadesFiltradas: any[] = [];
  fechaSalidaActual: Date = new Date();

  // ---------------- Préstamo del cilindro ----------------
  // Modo: sin préstamo, por horas o por días. Sin préstamo no se programan avisos.
  modoPrestamo: 'NINGUNO' | 'HORAS' | 'DIAS' = 'NINGUNO';
  cantidadPrestamo: number | null = null;
  readonly opcionesDias: number[] = [1, 2, 3, 5, 7, 10, 15, 20, 25, 30];
  readonly opcionesHoras: number[] = [2, 4, 6, 8, 12, 24];

  // Resultado calculado (se actualiza en recalcularPrestamo, no en cada ciclo de pantalla)
  vencimiento: Date | null = null;
  avisosPlan: { cuando: Date; texto: string }[] = [];

  // Fecha base del préstamo: la de la salida original al editar, o la hora en que se abrió el formulario
  private fechaBasePrestamo: Date | null = null;
  private ahoraFormulario: Date = new Date();
  // Al editar: si el vencimiento no cambia se conservan los avisos ya guardados (y cuáles se enviaron)
  private avisosGuardados: any[] | null = null;
  private vencimientoGuardadoISO: string | null = null;

  // ---------------- Garantía (monto dejado a cuenta) ----------------
  conGarantia = false;
  // Hay que elegir "Sin garantía" o "Con garantía"; null = todavía no eligió
  decisionGarantia: 'SI' | 'NO' | null = null;
  /** El préstamo es obligatorio: hay que tocar Sin préstamo, Por horas o Por días antes de registrar. */
  prestamoDecidido = false;
  garantiaMonto: number | null = null;
  garantiaMoneda: 'PEN' | 'USD' = 'PEN';
  garantiaNota: string = '';
  montoTotal: number | null = null;   // monto de todo (lo que debe pagar el cliente)
  private garantiaEstadoActual: string | null = null; // RETENIDA / DEVUELTA / APLICADA (al editar)

  // Datos de ELECTRAMETAL desde los que se enviarán los recordatorios
  readonly EMPRESA_NOMBRE = 'ELECTRAMETAL NORPERÚ S.A.C.';
  readonly EMPRESA_WHATSAPP = '902468152';
  readonly EMPRESA_CORREO = 'ventas@electrametal.com';

  private searchTimeout: any;

  // --- Modo edición: se llega desde el Historial de Salidas con ?editar=<id> ---
  modoEdicion: boolean = false;
  salidaEditandoId: any = null;
  // Series que ya pertenecían a esta salida antes de editarla (no cuentan como "ya salió")
  private seriesOriginalesEdicion: Set<string> = new Set();
  // Nombre de quien registró originalmente la salida que se edita
  private registradoPorOriginal: string = '';
  // Firma digital del cliente (imagen PNG en data URL) y cuándo firmó. Se guarda dentro del JSONB
  // de cilindros_egresados (en el primer cilindro), igual que registrado_por: no requiere migración.
  private firmaCliente: string = '';
  private firmaFecha: string = '';
  // Firma de quien entrega (el usuario que registra el despacho)
  private firmaEntrega: string = '';
  private firmaEntregaFecha: string = '';
  // Almacén de origen original de cada serie de la salida que se edita
  private origenOriginalPorSerie: Map<string, { almacenId: number | null; nombre: string }> = new Map();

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
    addIcons({arrowBackOutline,timeOutline,searchOutline,qrCodeOutline,cameraOutline,personOutline,storefrontOutline,calendarOutline,notificationsOutline,cashOutline,chevronForwardOutline,flaskOutline,arrowForwardOutline,exitOutline,businessOutline,saveOutline,personAddOutline,locationSharp,cardOutline,addCircleOutline,trashOutline,checkmarkDoneOutline,closeCircleOutline,checkmarkOutline});
  }

  async ngOnInit() {
    this.fechaSalidaActual = new Date();
    await Promise.all([
      this.cargarAlmacenes(),
      this.cargarEntidades(),
      this.cargarProveedores()
    ]);

    // Si vienes del Historial con "Editar", se carga esa salida en este mismo formulario
    this.route.queryParamMap.subscribe(params => {
      const id = params.get('editar');
      if (id) {
        this.cargarSalidaParaEdicion(id);
      }
    });
  }

  /**
   * Carga una salida ya guardada en el formulario completo (cliente/destino,
   * almacén destino, estado, observación y lista de cilindros) para modificarla.
   */
  async cargarSalidaParaEdicion(id: string) {
    this.cargando = true;
    this.cdRef.detectChanges();

    try {
      const { data, error } = await this.supabaseService.supabase
        .from('salida_cilindros')
        .select('*')
        .eq('id', id)
        .single();

      if (error || !data) {
        throw error || new Error('No se encontró el registro.');
      }

      this.modoEdicion = true;
      this.salidaEditandoId = data.id;

      // Si la salida fue a un proveedor, su id quedó guardado junto a los cilindros
      const cilindrosEdit: any[] = Array.isArray(data.cilindros_egresados) ? data.cilindros_egresados : [];
      const dePro = cilindrosEdit.find((c: any) => c?.destino_tipo === 'PROVEEDOR');
      if (!data.cliente_id && dePro) {
        this.tipoDestino = 'PROVEEDOR';
        this.proveedorSeleccionadoId = dePro.destino_proveedor_id ?? null;
        this.entidadSeleccionadaId = null;
      } else {
        this.tipoDestino = 'CLIENTE';
        this.entidadSeleccionadaId = data.cliente_id ?? null;
        this.proveedorSeleccionadoId = null;
      }
      this.estado = data.estado || 'LLENO';
      this.almacenDestinoId = data.almacen_destino_id ?? null;
      this.personaRecojo = data.responsable_recojo || '';
      this.dniRecojo = data.dni_responsable_recojo || '';
      this.almacenId = data.almacen_id ?? null;
      this.fechaBasePrestamo = data.created_at ? new Date(data.created_at) : null;
      this.modoPrestamo = data.unidad_prestamo || (data.dias_prestamo ? 'DIAS' : 'NINGUNO');
      this.cantidadPrestamo = data.cantidad_prestamo ?? data.dias_prestamo ?? null;
      this.avisosGuardados = Array.isArray(data.avisos_prestamo) ? data.avisos_prestamo : null;
      this.vencimientoGuardadoISO = data.vencimiento_at ? new Date(data.vencimiento_at).toISOString() : null;
      this.conGarantia = data.garantia_monto !== null && data.garantia_monto !== undefined;
      this.garantiaMonto = this.conGarantia ? Number(data.garantia_monto) : null;
      this.garantiaMoneda = data.garantia_moneda === 'USD' ? 'USD' : 'PEN';
      this.garantiaNota = data.garantia_nota || '';
      this.montoTotal = data.garantia_total !== null && data.garantia_total !== undefined ? Number(data.garantia_total) : null;
      this.garantiaEstadoActual = data.garantia_estado || null;
      this.decisionGarantia = this.conGarantia ? 'SI' : (this.modoPrestamo !== 'NINGUNO' ? 'NO' : null);
      this.prestamoDecidido = true;
      this.recalcularPrestamo();

      const nombreDestinoAlmacen = this.obtenerNombreAlmacenDestino();
      const nombreEntidad = this.obtenerNombreEntidadSeleccionada();
      const fechaSalida = data.created_at ? new Date(data.created_at) : new Date();

      const cilindros = Array.isArray(data.cilindros_egresados) ? data.cilindros_egresados : [];
      this.origenOriginalPorSerie = new Map();
      this.registradoPorOriginal = String(cilindros.find((c: any) => c?.registrado_por)?.registrado_por || '');
      // Al editar se conserva la firma que ya tenía la salida (si la tenía)
      this.firmaCliente = String(cilindros.find((c: any) => c?.firma_cliente)?.firma_cliente || '');
      this.firmaFecha = String(cilindros.find((c: any) => c?.firma_fecha)?.firma_fecha || '');
      this.firmaEntrega = String(cilindros.find((c: any) => c?.firma_entrega)?.firma_entrega || '');
      this.firmaEntregaFecha = String(cilindros.find((c: any) => c?.firma_entrega_fecha)?.firma_entrega_fecha || '');
      const primero: any = cilindros[0] || {};
      const condEnvio: string[] = Array.isArray(primero.condiciones_envio) ? primero.condiciones_envio : [];
      this.condicionesEnvio = { ph: condEnvio.includes('P.H.'), valvula: condEnvio.includes('CAMBIO_VALVULA') };
      this.motivoDevolucion = primero.motivo_devolucion || '';
      this.motivoDetalle = primero.motivo_detalle || '';

      // De quién es cada cilindro: lo guardado con el despacho o, si es un registro antiguo, el dueño actual
      const propietarios = await this.resolverPropietarios(
        cilindros
          .map((c: any) => c.numero_serie || c.numeroSerie || c.serie || '')
          .filter((s: string) => !!s)
      );

      this.listaCilindros = cilindros
        .map((c: any) => {
          const numeroSerie = c.numero_serie || c.numeroSerie || c.serie || '';
          const origenAlmacenId = c.origen_almacen_id ?? data.almacen_id ?? null;
          const origenNombre = c.origen_nombre
            || (origenAlmacenId && this.mapaAlmacenes[origenAlmacenId] ? this.mapaAlmacenes[origenAlmacenId] : '');

          if (numeroSerie) {
            this.origenOriginalPorSerie.set(normalizarSerie(numeroSerie), {
              almacenId: origenAlmacenId,
              nombre: origenNombre
            });
          }

          return {
            numeroSerie,
            tipoGas: c.tipo_gas || c.tipoGas || '',
            capacidad: c.capacidad || '',
            estado: data.estado || 'LLENO',
            origenAlmacenId,
            origenNombre,
            destinoAlmacenId: data.almacen_destino_id ?? null,
            destinoAlmacenNombre: nombreDestinoAlmacen,
            destinoEntidadNombre: nombreEntidad,
            destinoDireccion: this.obtenerDireccionEntidadSeleccionada(),
            fechaSalida,
            metodoIdentificacion: c.metodo_identificacion || 'manual',
            ia: c.ia || null,
            propietario: c.propietario || propietarios.get(normalizarSerie(numeroSerie)) || null,
            duenoTipo: c.dueno_tipo || null,
            entreClientes: !!c.entre_clientes,
            codigoProducto: c.codigo_producto || ''
          };
        })
        .filter((c: any) => c.numeroSerie);

      this.seriesOriginalesEdicion = new Set(
        this.listaCilindros.map((c: any) => normalizarSerie(c.numeroSerie))
      );

      this.cilindroEncontrado = null;
      // Al editar, el número de serie registrado se ve en el buscador
      // (si hay varios cilindros, se muestran todos separados por coma).
      this.serieActual = this.listaCilindros.map((c: any) => c.numeroSerie).join(', ');
    } catch (err: any) {
      console.error('Error al cargar la salida para editar:', err);
      await this.mostrarAlerta('Error', err?.message || 'No se pudo cargar el registro para editar.');
      this.modoEdicion = false;
      this.salidaEditandoId = null;
    } finally {
      this.cargando = false;
      this.cdRef.detectChanges();
    }
  }

  ionViewWillEnter() {
    this.cargarAlmacenes();
  }

  regresar() {
    this.navCtrl.back();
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
      duration: 2500,
      color: color,
      position: 'bottom'
    });
    await toast.present();
  }

  async cargarAlmacenes() {
    try {
      const { data, error } = await this.supabaseService.supabase
        .from('almacenes')
        .select('id, nombre')
        .order('nombre', { ascending: true });

      if (error) {
        console.error('Error al obtener almacenes:', error);
      } else {
        this.listaAlmacenes = data || [];
        this.mapaAlmacenes = {};
        this.listaAlmacenes.forEach((alm: any) => {
          this.mapaAlmacenes[alm.id] = alm.nombre;
        });
      }
    } catch (err) {
      console.error('Error al conectar con la tabla almacenes:', err);
    }
  }

  async cargarEntidades() {
    try {
      const { data, error } = await this.supabaseService.supabase
        .from('clientes')
        .select('*');

      if (error) throw error;

      this.listaEntidades = data || [];
      this.entidadesFiltradas = [...this.listaEntidades];
    } catch (err) {
      console.error('Error al cargar entidades:', err);
    }
  }

  async cargarProveedores() {
    try {
      const { data, error } = await this.supabaseService.supabase
        .from('proveedores')
        .select('*');

      if (error) throw error;

      this.listaProveedores = data || [];
    } catch (err) {
      console.error('Error al cargar proveedores:', err);
    }
  }

  // Lista de la que se elige el destinatario según el tipo (cliente o proveedor)
  private get listaActiva(): any[] {
    return this.tipoDestino === 'CLIENTE' ? this.listaEntidades : this.listaProveedores;
  }

  // Id del destinatario elegido en la lista activa
  get destinoSeleccionadoId(): any {
    return this.tipoDestino === 'CLIENTE' ? this.entidadSeleccionadaId : this.proveedorSeleccionadoId;
  }

  // Registro completo del destinatario elegido (cliente o proveedor)
  private entidadActual(): any {
    const id = this.destinoSeleccionadoId;
    return id ? this.listaActiva.find(e => e.id === id) || null : null;
  }

  elegirTipoDestino(tipo: 'CLIENTE' | 'PROVEEDOR') {
    if (this.tipoDestino === tipo) return;
    this.tipoDestino = tipo;
    // El préstamo y la garantía son solo para clientes: al pasar a proveedor se limpian
    if (tipo === 'PROVEEDOR') {
      this.modoPrestamo = 'NINGUNO';
      this.cantidadPrestamo = null;
      this.recalcularPrestamo();
      this.elegirGarantia(false);
      this.decisionGarantia = null;
      this.prestamoDecidido = false;
    }
    this.entidadesFiltradas = [...this.listaActiva];
    this.ajustarEstado();
    this.cdRef.detectChanges();
  }

  // --- Modal buscador de cliente/empresa destino ---
  abrirModalBuscador() {
    this.entidadesFiltradas = [...this.listaActiva];
    this.modalAbierto = true;
  }

  cerrarModalBuscador() {
    this.modalAbierto = false;
  }

  filtrarEntidades(event: any) {
    const termino = (event?.target?.value || '').toLowerCase().trim();

    if (!termino) {
      this.entidadesFiltradas = [...this.listaActiva];
      return;
    }

    this.entidadesFiltradas = this.listaActiva.filter(ent => {
      const nombre = String(ent.razon_social || ent.nombre_razon_social || ent.nombres || ent.nombre || '').toLowerCase();
      const doc = String(ent.ruc || ent.dni || ent.num_documento || ent.numero_documento || '').toLowerCase();
      return nombre.includes(termino) || doc.includes(termino);
    });
  }

  seleccionarEntidadModal(entidad: any) {
    // Si ya se buscó un cilindro y esta persona/empresa es quien lo tiene
    // actualmente (por id, o por nombre si no hay id de cliente asociado),
    // no tiene sentido "entregárselo" de nuevo a sí misma.
    if (this.cilindroEncontrado) {
      const nombreCandidato = entidad.razon_social || entidad.nombre_razon_social || entidad.nombres || entidad.nombre || '';
      if (this.esMismoPoseedorActual(this.tipoDestino === 'CLIENTE' ? (entidad.id ?? null) : null, nombreCandidato)) {
        this.modalAbierto = false;
        const nombreEntidad = this.origenActualEntidadNombre || 'Esta persona/empresa';
        this.mostrarAlerta(
          'Ya lo tiene',
          `${nombreEntidad} ya tiene el cilindro ${this.cilindroEncontrado.numero_serie}. Selecciona otro destinatario.`
        );
        return;
      }
    }

    if (this.tipoDestino === 'CLIENTE') this.entidadSeleccionadaId = entidad.id;
    else this.proveedorSeleccionadoId = entidad.id;
    this.modalAbierto = false;
  }

  obtenerNombreEntidadSeleccionada(): string {
    const seleccionada = this.entidadActual();
    if (!seleccionada) return '';

    const nombre = seleccionada.razon_social || seleccionada.nombre_razon_social || seleccionada.nombres || seleccionada.nombre || '';
    const doc = seleccionada.ruc || seleccionada.dni || seleccionada.num_documento || seleccionada.numero_documento || '';

    return doc ? `${nombre.toUpperCase()} (${doc})` : nombre.toUpperCase();
  }

  /**
   * Normaliza un texto para comparar nombres sin que tildes, mayúsculas o
   * espacios de más generen falsos negativos.
   */
  private normalizarTexto(texto: string | null | undefined): string {
    return (texto || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toUpperCase();
  }

  /**
   * Determina si el destinatario candidato (id y/o nombre) es la MISMA
   * persona/empresa que ya tiene el cilindro ahora mismo.
   *
   * Compara primero por ID (más confiable). Si no hay ID de origen (por
   * ejemplo, el cilindro está "en planta" y el poseedor mostrado es el
   * nombre de la propia empresa, sin un cliente_id asociado), compara por
   * nombre normalizado como respaldo.
   */
  private esMismoPoseedorActual(candidatoId: number | null, candidatoNombre: string): boolean {
    if (!this.origenActualEntidadNombre && !this.origenActualEntidadId) return false;

    if (candidatoId && this.origenActualEntidadId) {
      return candidatoId === this.origenActualEntidadId;
    }

    const nombreOrigen = this.normalizarTexto(this.origenActualEntidadNombre);
    const nombreCandidato = this.normalizarTexto(candidatoNombre);
    return !!nombreOrigen && !!nombreCandidato && nombreOrigen === nombreCandidato;
  }

  /**
   * Dirección del cliente / empresa elegido como destino, tal como está en su
   * registro de clientes. Devuelve '' si no hay destinatario o no tiene dirección.
   */
  obtenerDireccionEntidadSeleccionada(): string {
    const ent = this.entidadActual();
    return ent?.direccion ? String(ent.direccion).trim() : '';
  }

  /**
   * Nombre legible del almacén al que se transfiere el cilindro.
   * Devuelve '' si no se eligió ninguno (salida normal, sin transferencia).
   */
  obtenerNombreAlmacenDestino(): string {
    if (!this.almacenDestinoId) return '';
    return this.mapaAlmacenes[this.almacenDestinoId] || `Almacén #${this.almacenDestinoId}`;
  }

  /**
   * Devuelve la clase de color según el tipo de gas, sin depender de que el
   * texto venga EXACTAMENTE igual (tildes, mayúsculas o espacios de más
   * suelen romper una comparación === directa contra el valor de la BD).
   */
  obtenerClaseBadgeGas(tipoGas: string | null | undefined): string {
    if (!tipoGas) return '';

    // Quita tildes (NFD separa la letra de su acento y lo eliminamos),
    // pasa a mayúsculas y recorta espacios sobrantes.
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

  // --- Búsqueda / escaneo de cilindros ---
  onInputCodigo(event: any) {
    const valor = event.detail.value || '';
    this.metodoIdentificacion = 'manual';
    this.trazaIAActual = null;

    if (this.searchTimeout) {
      clearTimeout(this.searchTimeout);
    }

    // Si se borra la serie, desaparece también el cilindro encontrado (datos, dueño y ubicación)
    if (!valor.trim()) {
      this.cilindroEncontrado = null;
      this.productoActual = null;
      this.duenoResuelto = null;
      this.origenActualNombre = '';
      this.origenActualEntidadNombre = '';
      this.origenActualEntidadId = null;
      this.origenActualFecha = null;
      this.ajustarEstado();
    }

    if (valor.trim().length >= 3) {
      // Búsqueda automática mientras se escribe: en silencio, sin avisos de "No encontrado"
      this.searchTimeout = setTimeout(() => {
        this.buscarCilindroPorSerie(true);
      }, 400);
    }
  }

  // ---------------- Condición del despacho (según de quién es el cilindro) ----------------

  /** ¿El registro de `clientes` es la propia ELECTRAMETAL? (por RUC o por nombre). Si lo es, el cilindro NO es de un cliente. */
  private esClienteElectrametal(c: any): boolean {
    const cli = Array.isArray(c) ? c[0] : c;
    if (!cli) return false;
    const doc = String(cli.num_documento || '').trim();
    const nombre = String(cli.nombre_razon_social || '').trim().toUpperCase();
    return doc === this.rucProveedor || nombre.includes('ELECTRAMETAL');
  }

  /** De quién es el cilindro buscado: sin cliente asociado, o con el registro de ELECTRAMETAL en `clientes` = ELECTRAMETAL;
   *  con cualquier otro cliente = del cliente. */
  get propietarioCilindroActual(): Propietario | null {
    if (!this.cilindroEncontrado) return null;
    const id = this.cilindroEncontrado.cliente_id;
    if (id === null || id === undefined) return 'ELECTRAMETAL';
    return this.esClienteElectrametal(this.cilindroEncontrado.clientes) ? 'ELECTRAMETAL' : 'CLIENTE';
  }

  /**
   * Cómo se llama el despacho de un cilindro según su dueño y el destino:
   *  - a un cliente, cilindro de ELECTRAMETAL  -> ASIGNACION (se presta, solo lleno)
   *  - a su mismo cliente, cilindro del cliente -> DEVOLUCION
   *  - a otro cliente, cilindro de un cliente   -> ASIGNACION (de un cliente a otro cliente)
   *  - a un proveedor                          -> PROVEEDOR
   */
  private tipoDespachoDe(
    propietario: Propietario | null | undefined,
    duenoTipo?: string | null,
    entreClientes = false
  ): TipoDespacho | null {
    if (!propietario) return null;
    if (this.tipoDestino === 'PROVEEDOR') return duenoTipo === 'PROVEEDOR' ? 'DEVOLUCION_PROVEEDOR' : 'PROVEEDOR';
    return propietario === 'ELECTRAMETAL' || entreClientes ? 'ASIGNACION' : 'DEVOLUCION';
  }

  /** El cilindro es de un cliente y el destino elegido es OTRO cliente (compara por RUC/DNI; si falta, por id). */
  get entreClientesActual(): boolean {
    if (this.tipoDestino !== 'CLIENTE' || this.propietarioCilindroActual !== 'CLIENTE') return false;
    if (this.duenoResuelto?.tipo === 'PROVEEDOR') return false;
    const dest = this.entidadActual();
    if (!dest) return false;
    const c = this.cilindroEncontrado?.clientes;
    const cli = Array.isArray(c) ? c[0] : c;
    const docDueno = String(cli?.num_documento || '').trim();
    const docDestino = String(dest.ruc || dest.dni || dest.num_documento || dest.numero_documento || '').trim();
    if (docDueno && docDestino) return docDueno !== docDestino;
    const idDueno = this.cilindroEncontrado?.cliente_id;
    return idDueno !== null && idDueno !== undefined && String(idDueno) !== String(dest.id);
  }

  get tipoDespachoActual(): TipoDespacho | null {
    return this.tipoDespachoDe(this.propietarioCilindroActual, this.duenoResuelto?.tipo, this.entreClientesActual);
  }

  /** Tipo de despacho en curso: el de la lista si ya hay cilindros; si no, el del cilindro buscado. */
  get tipoDespachoActivo(): TipoDespacho | null {
    if (this.listaCilindros.length > 0) return this.tipoDespachoDe(this.listaCilindros[0].propietario, this.listaCilindros[0].duenoTipo, this.listaCilindros[0].entreClientes);
    return this.tipoDespachoActual;
  }

  /** El préstamo (y la garantía) solo existen para cilindros de ELECTRAMETAL enviados a un cliente (Asignación).
   *  Antes de identificar el cilindro y con destino Cliente se muestra para ir preparándolo. */
  get mostrarPrestamo(): boolean {
    if (this.tipoDestino !== 'CLIENTE') return false;
    const tipo = this.tipoDespachoActivo;
    return tipo === 'ASIGNACION' || tipo === null;
  }

  /** Estados que se pueden elegir: en Asignación solo LLENO (no se asignan ni prestan vacíos). */
  get opcionesEstado(): { valor: string; etiqueta: string }[] {
    const tipo = this.tipoDespachoActivo;
    if (tipo === 'ASIGNACION') return [ESTADOS_DESPACHO[0]];
    // Envío o devolución a proveedor: el cilindro sale VACÍO (se fija solo, sin elegirlo)
    if (tipo === 'PROVEEDOR' || tipo === 'DEVOLUCION_PROVEEDOR') return [ESTADOS_DESPACHO[1]];
    return ESTADOS_DESPACHO;
  }

  etiquetaDespacho(item: any): string {
    const tipo = this.tipoDespachoDe(item?.propietario, item?.duenoTipo, item?.entreClientes);
    if (tipo === 'ASIGNACION') return 'ASIGNACIÓN';
    if (tipo === 'DEVOLUCION') return 'DEVOLUCIÓN';
    if (tipo === 'PROVEEDOR') return 'ENVÍO A PROVEEDOR';
    if (tipo === 'DEVOLUCION_PROVEEDOR') return 'DEVOLUCIÓN A PROVEEDOR';
    return '';
  }

  get esEnvioProveedor(): boolean { return this.tipoDespachoActivo === 'PROVEEDOR'; }
  get esDevolucionProveedor(): boolean { return this.tipoDespachoActivo === 'DEVOLUCION_PROVEEDOR'; }
  /** En envío / devolución a proveedor el estado es VACÍO y no se elige. */
  get estadoAutomatico(): boolean { return this.esEnvioProveedor || this.esDevolucionProveedor; }

  /**
   * Estado con el que sale el cilindro por defecto: el mismo con el que fue ingresado (LLENO o VACIO).
   * Si no hay dato, sale LLENO (lo normal en un despacho). Solo aplica cuando hay más de una opción:
   * en Asignación siempre es LLENO y en envío/devolución a proveedor siempre VACÍO. Se puede cambiar a mano.
   */
  private aplicarEstadoDeIngreso(cilindro: any) {
    const valores = this.opcionesEstado.map(o => o.valor);
    if (valores.length <= 1) return;
    const crudo = String(cilindro?.estado_cilindro ?? cilindro?.estado ?? '').toUpperCase();
    const deIngreso = crudo.includes('VAC') ? 'VACIO' : 'LLENO';
    this.estado = valores.includes(deIngreso) ? deIngreso : valores[0];
  }

  /** Si solo hay una opción de estado se elige sola; si el estado elegido ya no vale, se vacía. */
  private ajustarEstado() {
    const valores = this.opcionesEstado.map(o => o.valor);
    if (valores.length === 1) this.estado = valores[0];
    else if (this.estado && !valores.includes(this.estado)) this.estado = '';
  }

  /** Dueño actual de cada serie (por la tabla cilindros), para los despachos guardados antes de este cambio. */
  private async resolverPropietarios(series: string[]): Promise<Map<string, Propietario>> {
    const mapa = new Map<string, Propietario>();
    if (series.length === 0) return mapa;

    const { data, error } = await this.supabaseService.supabase
      .from('cilindros')
      .select('numero_serie, cliente_id, clientes ( nombre_razon_social, num_documento )')
      .in('numero_serie', series);
    if (error) throw error;

    (data || []).forEach((c: any) => {
      const esElectrametal = c.cliente_id === null || c.cliente_id === undefined || this.esClienteElectrametal(c.clientes);
      mapa.set(normalizarSerie(c.numero_serie), esElectrametal ? 'ELECTRAMETAL' : 'CLIENTE');
    });
    return mapa;
  }

  // Dueño REAL del cilindro buscado, resuelto igual que en Recojo de proveedor
  // (ELECTRAMETAL, CLIENTE o PROVEEDOR). Se actualiza cada vez que se busca una serie.
  duenoResuelto: { tipo: 'ELECTRAMETAL' | 'CLIENTE' | 'PROVEEDOR'; nombre: string; doc: string } | null = null;

  /**
   * Determina de quién es el cilindro usando la tabla `cilindros`:
   * - cliente_id vacío      -> ELECTRAMETAL
   * - cliente_id con valor  -> CLIENTE (nombre y RUC/DNI desde `clientes`),
   *                            o PROVEEDOR si ese RUC existe en la tabla `proveedores`
   *                            (se muestra con el nombre vigente del proveedor)
   */
  private async resolverDueno(d: any): Promise<{ tipo: 'ELECTRAMETAL' | 'CLIENTE' | 'PROVEEDOR'; nombre: string; doc: string }> {
    // Sin cliente, o con el registro de ELECTRAMETAL en `clientes`: el cilindro es de ELECTRAMETAL
    if (d.cliente_id === null || d.cliente_id === undefined || this.esClienteElectrametal(d.clientes)) {
      return { tipo: 'ELECTRAMETAL', nombre: this.razonSocial, doc: `RUC: ${this.rucProveedor}` };
    }

    const c = d.clientes;
    const cli = Array.isArray(c) ? c[0] : c;
    const nombre = String(cli?.nombre_razon_social || '').trim().toUpperCase();
    const numDoc = String(cli?.num_documento || '').trim();
    const tipoDoc = String(
      cli?.tipo_documento || (numDoc.length === 11 ? 'RUC' : numDoc.length === 8 ? 'DNI' : 'DOC')
    ).trim().toUpperCase();

    // Si el propietario es un proveedor (se guardó una copia en `clientes` al registrar el cilindro),
    // se muestra como PROVEEDOR y con el nombre vigente de la tabla `proveedores`.
    if (numDoc) {
      let prov = this.listaProveedores.find(p => String(p.ruc || '').trim() === numDoc);
      if (!prov) {
        const { data } = await this.supabaseService.supabase
          .from('proveedores').select('*').eq('ruc', numDoc).maybeSingle();
        prov = data || undefined;
      }
      if (prov) {
        return {
          tipo: 'PROVEEDOR',
          nombre: String(prov.razon_social || nombre).trim().toUpperCase(),
          doc: `RUC: ${numDoc}`
        };
      }
    }

    return {
      tipo: 'CLIENTE',
      nombre: nombre || 'SIN DUEÑO ASIGNADO',
      doc: numDoc ? `${tipoDoc}: ${numDoc}` : ''
    };
  }

  get duenoCilindroTipo(): string {
    return this.duenoResuelto?.tipo || '';
  }

  // Dueño del cilindro encontrado
  get duenoCilindroNombre(): string {
    if (this.duenoResuelto) return this.duenoResuelto.nombre;
    if (this.propietarioCilindroActual === 'ELECTRAMETAL') return this.razonSocial;
    const c = this.cilindroEncontrado?.clientes;
    const cli = Array.isArray(c) ? c[0] : c;
    return (cli?.nombre_razon_social || '').toUpperCase() || 'SIN DUEÑO ASIGNADO';
  }

  get duenoCilindroDocumento(): string {
    if (this.duenoResuelto) return this.duenoResuelto.doc;
    if (this.propietarioCilindroActual === 'ELECTRAMETAL') return `RUC: ${this.rucProveedor}`;
    const c = this.cilindroEncontrado?.clientes;
    const cli = Array.isArray(c) ? c[0] : c;
    return cli?.num_documento ? `${cli.tipo_documento || 'DOC'}: ${cli.num_documento}` : '';
  }

  /** Busca en productos_codigos el código que corresponde al gas y la capacidad del cilindro (null si no hay). */
  private async resolverCodigoProducto(cil: any): Promise<{ codigo: string; descripcion: string } | null> {
    try {
      const gas = String(cil?.tipo_gas || '').trim().toUpperCase();
      const contenido = cil?.contenido;
      if (!gas || contenido === null || contenido === undefined || contenido === '') return null;

      let q = this.supabaseService.supabase
        .from('productos_codigos')
        .select('codigo, descripcion')
        .eq('activo', true)
        .eq('tipo_gas', gas)
        .eq('contenido', contenido);
      const unidad = String(cil?.unidad_medida || '').trim();
      if (unidad && gas !== 'ACETILENO') q = q.eq('unidad_medida', unidad);

      const { data, error } = await q.limit(1);
      if (error || !data || data.length === 0) return null;
      return { codigo: String(data[0].codigo || ''), descripcion: String(data[0].descripcion || '') };
    } catch {
      return null; // si la tabla aún no existe, el despacho sigue funcionando
    }
  }

  private escaparIlike(texto: string): string {
    return texto.replace(/[\\%_]/g, m => '\\' + m);
  }

  /**
   * Busca el cilindro en la tabla `cilindros` sin distinguir mayúsculas de minúsculas.
   * Prueba cada candidato (serie normalizada y lo escrito tal cual) hasta encontrarlo.
   */
  private async buscarCilindroEnInventario(...candidatos: string[]): Promise<{ data: any | null; error: any | null }> {
    const probados = new Set<string>();

    for (const candidato of candidatos) {
      const texto = (candidato || '').trim();
      if (!texto || probados.has(texto.toLowerCase())) continue;
      probados.add(texto.toLowerCase());

      const { data, error } = await this.supabaseService.supabase
        .from('cilindros')
        .select('*, clientes ( nombre_razon_social, tipo_documento, num_documento )')
        .ilike('numero_serie', this.escaparIlike(texto))
        .limit(1)
        .maybeSingle();

      if (error) return { data: null, error };
      if (data) return { data, error: null };
    }

    return { data: null, error: null };
  }

  /**
   * @param silenciosa true cuando la búsqueda la dispara el propio tecleo (autobúsqueda):
   * si la serie aún no existe (porque se está escribiendo), no se muestra el aviso "No encontrado".
   * El botón de buscar, la tecla Enter, el QR y la foto sí lo muestran.
   */
  async buscarCilindroPorSerie(silenciosa: boolean = false) {
    if (!this.serieActual) return;

    const serieEscrita = this.serieActual.trim();
    if (!serieEscrita) return;

    // 1. Evitar agregar dos veces el mismo cilindro a la lista actual de salida
    //    (se compara sin distinguir mayúsculas ni espacios)
    const yaEstaEnLista = this.listaCilindros.some(
      c => normalizarSerie(c.numeroSerie) === normalizarSerie(serieEscrita)
    );
    if (yaEstaEnLista) {
      await this.mostrarAlerta('Atención', 'Este número de serie ya está agregado en la lista.');
      return;
    }

    // 2. El cilindro debe existir en el inventario. La búsqueda NO distingue mayúsculas de
    //    minúsculas: se encuentra tal como se haya escrito o como se haya registrado.
    const { data, error } = await this.buscarCilindroEnInventario(normalizarSerie(serieEscrita), serieEscrita);

    if (error) {
      console.error('Error al buscar el cilindro:', error);
      await this.mostrarAlerta('No se pudo buscar', `Ocurrió un error al consultar el cilindro: ${error.message}`);
      return;
    }

    if (!data) {
      this.cilindroEncontrado = null;
      this.duenoResuelto = null;
      this.origenActualNombre = '';
      this.origenActualEntidadNombre = '';
      this.origenActualEntidadId = null;
      this.origenActualFecha = null;
      if (!silenciosa) {
        await this.mostrarAlerta('No encontrado', 'El cilindro ingresado no existe.');
      }
      return;
    }

    // Serie tal como quedó registrada en el inventario (se usa de aquí en adelante)
    const serieLimpia = String(data.numero_serie || serieEscrita).trim();

    // 3. Estado ACTUAL = último movimiento en los historiales. Un cilindro sale,
    //    se recoge, vuelve a ingresar y vuelve a salir muchas veces: solo se
    //    bloquea si YA salió y todavía no se recogió (salida duplicada).
    let estado: EstadoCilindro;
    try {
      estado = await obtenerEstado(this.supabaseService.supabase, serieLimpia);
    } catch (err: any) {
      console.error('Error al verificar el estado del cilindro:', err);
      await this.mostrarAlerta('No se pudo verificar', `No se pudo confirmar el estado del cilindro: ${err?.message || err}`);
      return;
    }

    if (haSalido(estado) && !this.seriesOriginalesEdicion.has(normalizarSerie(serieLimpia))) {
      this.cilindroEncontrado = null;
      this.duenoResuelto = null;
      await this.mostrarAlerta(
        'Ya salió',
        `El cilindro ${serieLimpia} ya salió y figura en poder de ${this.describirDestino(estado)}. ` +
        `Para volver a sacarlo primero debe registrarse su Recojo.`
      );
      return;
    }

    // Dueño real (cliente, proveedor o Electrametal) cada vez que se busca una serie
    this.duenoResuelto = await this.resolverDueno(data);

    this.cilindroEncontrado = data;
    this.productoActual = await this.resolverCodigoProducto(data);
    this.fechaSalidaActual = new Date();
    this.ajustarEstado();
    this.aplicarEstadoDeIngreso(data);

    // En edición, una serie que ya era de esta salida conserva su almacén de origen original
    const origenOriginal = this.origenOriginalPorSerie.get(normalizarSerie(serieLimpia));
    if (origenOriginal) {
      this.aplicarOrigenResuelto(origenOriginal.almacenId, null, null);
      this.origenActualEntidadNombre = this.razonSocial;
    } else {
      this.resolverOrigenCilindro(data, estado);
    }
    this.cdRef.detectChanges();
  }

  /**
   * Aplica los datos de origen ya resueltos (venga de donde venga) a las
   * propiedades que pinta el HTML.
   */
  private aplicarOrigenResuelto(almacenId: number | null, fecha: string | null, clienteId: number | null) {
    this.almacenId = almacenId;
    this.origenActualNombre = almacenId && this.mapaAlmacenes[almacenId]
      ? this.mapaAlmacenes[almacenId]
      : (almacenId ? `Almacén #${almacenId}` : 'No especificado');
    this.origenActualFecha = fecha;
    this.origenActualEntidadId = clienteId ?? null;

    if (clienteId) {
      const ent = this.listaEntidades.find(e => e.id === clienteId);
      this.origenActualEntidadNombre = ent
        ? (ent.razon_social || ent.nombre_razon_social || ent.nombres || ent.nombre || '').toUpperCase()
        : '';
    } else {
      this.origenActualEntidadNombre = '';
    }
  }

  /**
   * Origen del cilindro: viene de su último movimiento (ingreso o recojo), que
   * indica en qué almacén quedó y desde cuándo. Está en planta, así que lo
   * tiene la propia empresa.
   */
  private resolverOrigenCilindro(cilindro: any, estado: EstadoCilindro) {
    const almacenId = estado.almacenId ?? cilindro?.almacen_actual_id ?? cilindro?.almacen_id ?? null;
    this.aplicarOrigenResuelto(almacenId, estado.fecha, null);
    this.origenActualEntidadNombre = this.razonSocial;
  }

  /** Texto legible de a dónde fue un cilindro que salió (para los avisos). */
  private describirDestino(estado: EstadoCilindro): string {
    const ent = this.listaEntidades.find(e => e.id === estado.clienteId);
    const cliente = ent
      ? (ent.razon_social || ent.nombre_razon_social || ent.nombres || ent.nombre || '').toUpperCase()
      : '';
    const almacenDestino = estado.almacenDestinoId
      ? `Almacén: ${this.mapaAlmacenes[estado.almacenDestinoId] || estado.almacenDestinoId}`
      : '';
    return cliente || estado.destino || almacenDestino || estado.observacion || 'un cliente / otro destino';
  }

  agregarCilindroALista() {
    if (!this.cilindroEncontrado) return;

    // El estado al despachar es obligatorio
    if (!this.estado) {
      this.mostrarAlerta('Falta el estado', 'Seleccione el estado al despachar antes de agregar el cilindro.');
      return;
    }

    const propietario = this.propietarioCilindroActual;

    // Asignación / préstamo: solo cilindros LLENOS de ELECTRAMETAL
    if (this.tipoDespachoActual === 'ASIGNACION' && this.estado !== 'LLENO') {
      this.mostrarAlerta(
        'Solo cilindros llenos',
        'Un cilindro de ELECTRAMETAL solo se puede asignar o prestar LLENO. No se asignan ni se prestan cilindros vacíos.'
      );
      return;
    }

    // En un mismo despacho a un cliente no se mezclan cilindros de ELECTRAMETAL (Asignación / Préstamo)
    // con cilindros del cliente (Devolución): cada uno tiene reglas distintas.
    if (this.listaCilindros.length > 0
      && this.tipoDespachoDe(this.listaCilindros[0].propietario, this.listaCilindros[0].duenoTipo, this.listaCilindros[0].entreClientes) !== this.tipoDespachoDe(propietario, this.duenoResuelto?.tipo, this.entreClientesActual)) {
      this.mostrarAlerta(
        'No se pueden mezclar',
        'En un mismo despacho no se pueden mezclar cilindros con condiciones distintas (Asignación, Devolución, envío a proveedor o devolución a proveedor). Regístralos en despachos separados.'
      );
      return;
    }

    // Si el destinatario ya seleccionado es quien actualmente tiene el
    // cilindro (por id, o por nombre si no hay id de cliente asociado —
    // por ejemplo, el cilindro está "en planta" bajo el nombre de tu propia
    // empresa), no se permite agregarlo: no tiene sentido entregárselo a
    // quien ya lo tiene.
    if (this.destinoSeleccionadoId) {
      const seleccionada = this.entidadActual();
      const nombreCandidato = seleccionada
        ? (seleccionada.razon_social || seleccionada.nombre_razon_social || seleccionada.nombres || seleccionada.nombre || '')
        : '';
      if (this.esMismoPoseedorActual(this.tipoDestino === 'CLIENTE' ? this.entidadSeleccionadaId : null, nombreCandidato)) {
        const nombreEntidad = this.origenActualEntidadNombre || 'ese destinatario';
        this.mostrarAlerta(
          'Ya lo tiene',
          `El cilindro ${this.cilindroEncontrado.numero_serie} ya está en poder de ${nombreEntidad}. Selecciona un destinatario distinto antes de agregarlo.`
        );
        return;
      }
    }

    this.listaCilindros.push({
      numeroSerie: this.cilindroEncontrado.numero_serie,
      tipoGas: this.cilindroEncontrado.tipo_gas,
      // La capacidad es el campo "contenido" del registro (en la unidad elegida; el acetileno va en KG).
      // Los litros son otro dato y ya no se usan como capacidad.
      capacidad: `${this.cilindroEncontrado.contenido || ''} ${this.cilindroEncontrado.tipo_gas === 'ACETILENO' ? 'KG' : (this.cilindroEncontrado.unidad_medida || '')}`.trim(),
      estado: this.estado,
      // Se guarda el origen ya resuelto por cilindro, por si en una misma
      // salida se agregan cilindros que venían de almacenes distintos.
      origenAlmacenId: this.almacenId,
      origenNombre: this.origenActualNombre,
      codigoProducto: this.productoActual?.codigo || '',
      // Destino al que va este cilindro, congelado en el momento de agregarlo
      destinoAlmacenId: this.almacenDestinoId,
      destinoAlmacenNombre: this.obtenerNombreAlmacenDestino(),
      destinoEntidadNombre: this.obtenerNombreEntidadSeleccionada(),
      destinoDireccion: this.obtenerDireccionEntidadSeleccionada(),
      fechaSalida: new Date(),
      metodoIdentificacion: this.metodoIdentificacion,
      ia: this.trazaIAActual,
      // De quién es el cilindro (de ahí sale si es Asignación o Devolución)
      propietario,
      // Dueño real: ELECTRAMETAL, CLIENTE o PROVEEDOR (los del proveedor solo se devuelven)
      duenoTipo: this.duenoResuelto?.tipo || null,
      // Cilindro de un cliente que sale a otro cliente (se registra como Asignación)
      entreClientes: this.entreClientesActual
    });

    this.cilindroEncontrado = null;
    this.productoActual = null;
    this.duenoResuelto = null;
    this.serieActual = '';
    this.metodoIdentificacion = 'manual';
    this.trazaIAActual = null;
    this.origenActualNombre = '';
    this.origenActualEntidadNombre = '';
    this.origenActualEntidadId = null;
    this.origenActualFecha = null;
    this.ajustarEstado();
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
    this.ajustarEstado();
    this.cdRef.detectChanges();
  }

  /**
   * Texto legible de A DÓNDE va la salida, para guardarlo en el cilindro y
   * mostrarlo luego en Recojo ("Lo tiene: ..."):
   *  - cliente/empresa (y almacén si además se transfiere), o
   *  - "Almacén: X" si es una transferencia sin cliente.
   */
  private textoDestino(): string {
    const ent = this.entidadActual();
    const cliente = ent
      ? (ent.razon_social || ent.nombre_razon_social || ent.nombres || ent.nombre || '').toUpperCase()
      : '';
    const almacen = this.obtenerNombreAlmacenDestino();

    if (cliente && almacen) return `${cliente} (Almacén: ${almacen})`;
    if (cliente) return cliente;
    if (almacen) return `Almacén: ${almacen}`;
    return '';
  }

  /** DNI de quien recoge: solo números y máximo 8 dígitos (también corrige lo que se pegue). */
  onDniRecojoInput(event: any) {
    const limpio = String(event?.detail?.value ?? '').replace(/\D/g, '').slice(0, 8);
    this.dniRecojo = limpio;
    if (event?.target) event.target.value = limpio;
  }

  // --- Guardar salida ---
  async guardarSalida() {
    // Evita que un doble clic o un toque repetido mientras ya se está
    // guardando dispare dos inserciones de la misma salida.
    if (this.cargando) return;

    if (!this.listaCilindros || this.listaCilindros.length === 0) {
      await this.mostrarAlerta('Atención', 'Debe agregar al menos un cilindro a la lista antes de guardar.');
      return;
    }

    // Es obligatorio asignar un cliente o proveedor: sin él no se puede registrar el despacho.
    const personaRecojoLimpia = (this.personaRecojo || '').trim().toUpperCase();
    const dniRecojoLimpio = (this.dniRecojo || '').trim();
    if (!this.destinoSeleccionadoId) {
      await this.mostrarAlerta(
        'Falta asignar cliente / proveedor',
        `No se puede registrar el despacho sin asignar un ${this.tipoDestino === 'CLIENTE' ? 'cliente' : 'proveedor'}. Elige en "Destino" a quién se le entrega el cilindro.`
      );
      return;
    }

    // Persona que recoge y su DNI: van juntos (o se dejan ambos vacíos)
    if (dniRecojoLimpio && !/^\d{8}$/.test(dniRecojoLimpio)) {
      await this.mostrarAlerta('DNI no válido', 'El DNI de quien recoge debe tener 8 dígitos.');
      return;
    }
    if ((personaRecojoLimpia && !dniRecojoLimpio) || (!personaRecojoLimpia && dniRecojoLimpio)) {
      await this.mostrarAlerta(
        'Faltan datos de quien recoge',
        'Completa el nombre de la persona responsable del recojo y su DNI, o deja ambos vacíos.'
      );
      return;
    }

    // Hay que saber de quién es cada cilindro: de ahí sale si es Asignación o Devolución
    const sinDueno = this.listaCilindros.filter(i => !i.propietario).map(i => i.numeroSerie);
    if (sinDueno.length > 0) {
      await this.mostrarAlerta(
        'No se pudo determinar el dueño',
        `No se pudo saber si estos cilindros son de ELECTRAMETAL o del cliente: ${sinDueno.join(', ')}. Quítalos de la lista y búscalos otra vez.`
      );
      return;
    }

    if (new Set(this.listaCilindros.map(i => this.tipoDespachoDe(i.propietario, i.duenoTipo, i.entreClientes))).size > 1) {
      await this.mostrarAlerta(
        'No se pueden mezclar',
        'En un mismo despacho no se pueden mezclar cilindros con condiciones distintas (Asignación, Devolución, envío a proveedor o devolución a proveedor). Regístralos en despachos separados.'
      );
      return;
    }

    // Devolución a proveedor: el motivo es obligatorio y, si es "Otros", hay que describirlo
    if (this.esDevolucionProveedor) {
      if (!this.motivoDevolucion) {
        await this.mostrarAlerta('Motivo de devolución', 'Elige si es Devolución, Devolución por fuga u Otros. Sin eso no se puede registrar el despacho.');
        return;
      }
      if (this.motivoDevolucion === 'OTROS' && !(this.motivoDetalle || '').trim()) {
        await this.mostrarAlerta('Descripción', 'Con "Otros" tienes que escribir la descripción del motivo.');
        return;
      }
    }

    const esAsignacion = this.tipoDespachoActivo === 'ASIGNACION';
    const aplicaPrestamo = esAsignacion;

    // El estado al despachar es obligatorio; en Asignación solo puede ser LLENO
    if (!this.estado) {
      await this.mostrarAlerta('Falta el estado', 'Seleccione el estado al despachar. Sin eso no se puede registrar el despacho.');
      return;
    }
    if (esAsignacion && this.estado !== 'LLENO') {
      await this.mostrarAlerta(
        'Solo cilindros llenos',
        'Un cilindro de ELECTRAMETAL solo se puede asignar o prestar LLENO. No se asignan ni se prestan cilindros vacíos.'
      );
      return;
    }

    // Asignación (cilindros de ELECTRAMETAL): préstamo y garantía son opcionales: "Sin préstamo" y sin garantía son válidos

    // Obligatorio: elegir Sin préstamo / Por horas / Por días y, si hay préstamo, Sin garantía o Con garantía
    if (aplicaPrestamo && !this.prestamoDecidido) {
      await this.mostrarAlerta('Falta el préstamo', 'Elija Sin préstamo, Por horas o Por días. Sin eso no se puede registrar el despacho.');
      return;
    }
    if (aplicaPrestamo && this.modoPrestamo !== 'NINGUNO' && this.decisionGarantia === null) {
      await this.mostrarAlerta('Falta la garantía', 'Elija Sin garantía o Agregar garantía. Sin eso no se puede registrar el despacho.');
      return;
    }

    // Préstamo: la cantidad de horas o de días debe ser un entero válido
    if (aplicaPrestamo && this.modoPrestamo !== 'NINGUNO') {
      const maximo = this.modoPrestamo === 'HORAS' ? 720 : 365;
      const q = this.cantidadPrestamo;
      if (q === null || !Number.isInteger(q) || q < 1 || q > maximo) {
        await this.mostrarAlerta(
          this.modoPrestamo === 'HORAS' ? 'Horas de préstamo' : 'Días de préstamo',
          `Indica un número entero entre 1 y ${maximo}.`
        );
        return;
      }
    }

    // Garantía: si es "con garantía" debe tener un monto válido
    if (aplicaPrestamo && this.conGarantia) {
      const m = this.garantiaMonto;
      if (m === null || !isFinite(m) || m <= 0 || m > 1000000) {
        await this.mostrarAlerta('Garantía', 'Indica el monto que dejan a cuenta (mayor a 0), o elige "Sin garantía".');
        return;
      }

      const t = this.montoTotal;
      if (t === null || !isFinite(t) || t <= 0 || t > 1000000) {
        await this.mostrarAlerta('Monto total', 'Indica el monto total (mayor a 0) para calcular lo restante.');
        return;
      }
      if (m > t) {
        await this.mostrarAlerta('Monto a cuenta', 'El monto dejado a cuenta no puede ser mayor que el monto total.');
        return;
      }
    }

    // Verificación final anti-duplicados: ninguno de los cilindros de la lista
    // debe figurar ya como salido (por ejemplo, si se despachó desde otro dispositivo).
    let estados: Map<string, EstadoCilindro>;
    try {
      estados = await cargarEstados(this.supabaseService.supabase);
    } catch (err: any) {
      await this.mostrarAlerta('No se pudo verificar', `No se pudo confirmar el estado de los cilindros: ${err?.message || err}`);
      return;
    }

    const yaFuera = this.listaCilindros
      .map(i => String(i.numeroSerie || '').trim())
      .filter(serie => serie !== ''
        && haSalido(estados.get(normalizarSerie(serie)))
        && !this.seriesOriginalesEdicion.has(normalizarSerie(serie)));

    if (yaFuera.length > 0) {
      await this.mostrarAlerta(
        'Cilindros ya despachados',
        `Estos cilindros ya salieron y aún no se recogen: ${yaFuera.join(', ')}. ` +
        `Quítalos de la lista (botón de basurero) e inténtalo otra vez.`
      );
      return;
    }

    const origenesUnicos = new Set(
      this.listaCilindros.map(i => i.origenAlmacenId).filter(id => id !== null && id !== undefined)
    );
    if (this.modoEdicion) {
      // En edición se conserva el almacén de origen de cada cilindro: no se repiten los avisos
    } else if (origenesUnicos.size === 0) {
      await this.mostrarAlerta(
        'Atención',
        'No se pudo determinar el almacén de origen de uno o más cilindros. Se guardará igual, pero te recomendamos asignarles un almacén (botón "Asignar almacén" en su ficha) para que el próximo historial salga completo.'
      );
    } else if (origenesUnicos.size > 1) {
      await this.mostrarAlerta(
        'Atención',
        'Los cilindros agregados provienen de almacenes distintos. Se registrará el origen de cada uno, pero verifica que sea correcto antes de guardar.'
      );
    }

    const almacenOrigenPrincipal = this.listaCilindros[0]?.origenAlmacenId ?? null;
    const destinoTexto = this.textoDestino();
    // Dirección del cliente/empresa según su registro de clientes (se guarda con cada cilindro)
    const direccionDestino = this.obtenerDireccionEntidadSeleccionada();
    // Nombre y documento del destinatario (cliente o proveedor), guardados con los cilindros
    const entDestino = this.entidadActual();
    const nombreDestino = String(entDestino?.razon_social || entDestino?.nombre_razon_social || entDestino?.nombres || entDestino?.nombre || '').toUpperCase();
    const documentoDestino = String(entDestino?.ruc || entDestino?.dni || entDestino?.num_documento || entDestino?.numero_documento || '');

    // Resumen que verá el cliente en la pantalla de firma (se arma ahora porque luego se limpia el formulario)
    const resumenFirma = {
      etiqueta: this.tipoDestino === 'CLIENTE' ? 'Cliente' : 'Proveedor',
      nombre: nombreDestino || destinoTexto || '',
      items: this.listaCilindros.map((i: any) => ({
        izq: `Serie ${i.numeroSerie || i.numero_serie || '-'}`,
        der: String(i.tipoGas || i.tipo_gas || '')
      })),
      total: `Total de cilindros: ${this.listaCilindros.length}`
    };

    this.cargando = true;
    this.cdRef.detectChanges();

    try {
      const userRes = await this.supabaseService.supabase.auth.getUser();
      const usuarioId = userRes?.data?.user?.id || null;
      // Nombre de quien hace la salida (el del Perfil), para mostrarlo en reportes y PDF
      const metaUsuario: any = userRes?.data?.user?.user_metadata || {};
      const nombreSesion: string = metaUsuario['nombre'] || metaUsuario['nombres'] || metaUsuario['name']
        || metaUsuario['full_name'] || localStorage.getItem('nombreUsuario') || userRes?.data?.user?.email || '';

      // Al editar se conserva quién hizo la salida originalmente; si esa salida
      // no tenía guardado quién la registró, se guarda el usuario con sesión iniciada
      const nombreUsuario: string = this.modoEdicion ? (this.registradoPorOriginal || nombreSesion) : nombreSesion;

      // Las firmas (quien entrega y quien recibe) son obligatorias y se piden ANTES de registrar la salida.
      // Si se cancela alguna, no se registra nada. Al editar se conservan las firmas que ya tenía.
      if (!this.modoEdicion) {
        this.cargando = false;
        this.cdRef.detectChanges();
        const firmas = await this.pedirFirmasAntes(resumenFirma, nombreUsuario);
        if (!firmas) {
          await this.mostrarAlerta('Falta la firma', 'Sin la firma de quien entrega y del cliente no se puede registrar el despacho. No se guardó nada.');
          return;
        }
        this.firmaEntrega = firmas.entrega;
        this.firmaEntregaFecha = firmas.fecha;
        this.firmaCliente = firmas.cliente;
        this.firmaFecha = firmas.fecha;
        this.cargando = true;
        this.cdRef.detectChanges();
      }

      const cilindrosPayload = this.listaCilindros.map((item, indice) => ({
        // La firma del cliente se guarda una sola vez (en el primer cilindro) para no repetir la imagen
        ...(indice === 0 && this.firmaCliente ? { firma_cliente: this.firmaCliente, firma_fecha: this.firmaFecha || new Date().toISOString() } : {}),
        ...(indice === 0 && this.firmaEntrega ? { firma_entrega: this.firmaEntrega, firma_entrega_fecha: this.firmaEntregaFecha || new Date().toISOString() } : {}),
        numero_serie: item.numeroSerie || item.numero_serie || '',
        tipo_gas: item.tipoGas || item.tipo_gas || '',
        capacidad: item.capacidad || item.litros || item.contenido || '',
        origen_almacen_id: item.origenAlmacenId ?? null,
        origen_nombre: item.origenNombre || '',
        destino: destinoTexto,
        destino_direccion: direccionDestino,
        registrado_por: nombreUsuario,
        destino_tipo: this.tipoDestino,
        // Dueño del cilindro y condición del despacho (ASIGNACION / DEVOLUCION / PROVEEDOR), dentro del JSONB
        propietario: item.propietario,
        tipo_despacho: this.tipoDespachoDe(item.propietario, item.duenoTipo, item.entreClientes),
        entre_clientes: !!item.entreClientes,
        dueno_tipo: item.duenoTipo || null,
        codigo_producto: item.codigoProducto || '',
        // Envío a proveedor: siempre llenado (sale VACÍO); además P.H. y/o cambio de válvula si se marcaron
        ...(this.esEnvioProveedor ? {
          condiciones_envio: ['LLENADO', ...(this.condicionesEnvio.ph ? ['P.H.'] : []), ...(this.condicionesEnvio.valvula ? ['CAMBIO_VALVULA'] : [])]
        } : {}),
        // Devolución a proveedor: motivo (y descripción manual si es "Otros")
        ...(this.esDevolucionProveedor ? {
          motivo_devolucion: this.motivoDevolucion,
          motivo_detalle: this.motivoDevolucion === 'OTROS' ? (this.motivoDetalle || '').trim() : ''
        } : {}),
        destino_nombre: nombreDestino,
        destino_documento: documentoDestino,
        ...(this.tipoDestino === 'PROVEEDOR' ? { destino_proveedor_id: this.proveedorSeleccionadoId } : {}),
        // Trazabilidad de la identificación, dentro del JSONB: sin migración.
        metodo_identificacion: item.metodoIdentificacion || 'manual',
        ...(item.ia ? { ia: item.ia } : {})
      }));

      // Al crear, el préstamo cuenta desde el momento exacto de guardar
      if (!this.modoEdicion) {
        this.ahoraFormulario = new Date();
        this.recalcularPrestamo();
      }
      // El préstamo y la garantía solo valen en Asignación; en Devolución o envío a proveedor se guardan vacíos
      const venc = aplicaPrestamo ? this.vencimiento : null;
      const conGar = aplicaPrestamo && this.conGarantia;
      const vencISO = venc ? venc.toISOString() : null;
      const conservarAvisos = this.modoEdicion && !!this.avisosGuardados && this.vencimientoGuardadoISO === vencISO;
      const avisosBase = venc
        ? (conservarAvisos
            ? this.avisosGuardados
            : this.avisosPlan.map(a => ({ cuando: a.cuando.toISOString(), tipo: a.texto, enviado: false })))
        : null;

      // Cada aviso lleva el detalle de pago para que el mensaje al cliente diga
      // el monto total, cuánto dejó a cuenta y cuánto resta.
      const pago = conGar ? {
        moneda: this.garantiaMoneda,
        total: this.montoTotal,
        a_cuenta: this.garantiaMonto,
        restante: this.garantiaRestante,
        texto: this.textoPago
      } : null;
      const avisosPayload = avisosBase ? avisosBase.map((a: any) => ({ ...a, pago })) : null;

      const datosSalida = {
        // Un proveedor no es un cliente: en ese caso cliente_id queda vacío
        cliente_id: this.tipoDestino === 'CLIENTE' ? (this.entidadSeleccionadaId || null) : null,
        estado: this.estado,
        almacen_id: almacenOrigenPrincipal,
        almacen_destino_id: this.almacenDestinoId,
        responsable_recojo: personaRecojoLimpia || null,
        dni_responsable_recojo: dniRecojoLimpio || null,
        // Préstamo: dias_prestamo y fecha_vencimiento se mantienen para los avisos que ya existen
        unidad_prestamo: venc ? this.modoPrestamo : null,
        cantidad_prestamo: venc ? this.cantidadPrestamo : null,
        dias_prestamo: venc && this.modoPrestamo === 'DIAS' ? this.cantidadPrestamo : null,
        fecha_vencimiento: venc ? this.aFechaISO(venc) : null,
        vencimiento_at: vencISO,
        avisos_prestamo: avisosPayload,
        // Garantía: monto dejado a cuenta
        garantia_total: conGar ? this.montoTotal : null,
        garantia_monto: conGar ? this.garantiaMonto : null,
        garantia_restante: conGar ? this.garantiaRestante : null,
        garantia_moneda: conGar ? this.garantiaMoneda : null,
        garantia_nota: conGar ? ((this.garantiaNota || '').trim() || null) : null,
        garantia_estado: conGar ? (this.garantiaEstadoActual || 'RETENIDA') : null,
        cilindros_egresados: cilindrosPayload,
        usuario_id: usuarioId
      };

      // Registrar el movimiento de salida. Con este registro el cilindro pasa a
      // estar FUERA (y aparece en Recojo): el estado se calcula desde el
      // historial, no hace falta actualizar la tabla `cilindros`.
      if (this.modoEdicion && this.salidaEditandoId) {
        // Edición: se actualiza la misma salida (conserva su fecha y el usuario que la creó)
        const datosActualizar: any = { ...datosSalida };
        delete datosActualizar.usuario_id;

        const { error } = await this.supabaseService.supabase
          .from('salida_cilindros')
          .update(datosActualizar)
          .eq('id', this.salidaEditandoId);

        if (error) throw error;

        await this.mostrarAlerta('¡Éxito!', 'El despacho se ha actualizado correctamente.');
        this.modoEdicion = false;
        this.salidaEditandoId = null;
        this.firmaCliente = '';
        this.firmaFecha = '';
        this.firmaEntrega = '';
        this.firmaEntregaFecha = '';
        this.seriesOriginalesEdicion = new Set();
        this.origenOriginalPorSerie = new Map();
        this.navCtrl.back();
      } else {
        const { error } = await this.supabaseService.supabase
          .from('salida_cilindros')
          .insert([datosSalida]);

        if (error) throw error;

        this.limpiarFormulario();

        await this.mostrarAlerta('¡Éxito!', 'El despacho se registró y quedó firmado por quien entrega y por el cliente.');
      }

    } catch (err: any) {
      console.error('Error al guardar en Supabase:', err);
      let mensajeError = err.message || err.error_description || 'Ocurrió un error inesperado al guardar.';
      if ((this.tipoDestino === 'PROVEEDOR' || !this.entidadSeleccionadaId) && /cliente_id/i.test(String(mensajeError)) && /null/i.test(String(mensajeError))) {
        mensajeError += '\n\nLa tabla salida_cilindros exige cliente. Para permitir salidas sin cliente ejecuta en Supabase: ALTER TABLE salida_cilindros ALTER COLUMN cliente_id DROP NOT NULL;';
      }
      await this.mostrarAlerta('Error de Guardado', `No se pudo registrar en la base de datos:\n${mensajeError}`);
    } finally {
      this.cargando = false;
      this.cdRef.detectChanges();
    }
  }

  // ===================== FIRMA DEL CLIENTE =====================

  // --- Firma del cliente en pantalla (misma lógica que el Recojo) ---
  modalFirmaAbierta: boolean = false;
  ordenPorFirmar: any = null;
  hayFirma: boolean = false;
  private canvasFirma: HTMLCanvasElement | null = null;
  private dibujando: boolean = false;
  private resolverFirma: ((firma: string | null) => void) | null = null;

  // Mientras el modal de firma se está cerrando (animación), la siguiente firma debe esperar
  // a que termine; si no, el evento didDismiss del modal anterior cancelaba la firma 2.
  private esperandoCierreModal: Promise<void> | null = null;
  private terminarEsperaCierre: (() => void) | null = null;

  async pedirFirmaCliente(resumen: any): Promise<string | null> {
    if (this.esperandoCierreModal) {
      // Tope de seguridad por si el evento de cierre nunca llega
      await Promise.race([
        this.esperandoCierreModal,
        new Promise<void>(res => setTimeout(res, 1000))
      ]);
      this.esperandoCierreModal = null;
      this.terminarEsperaCierre = null;
    }

    this.ordenPorFirmar = resumen;
    this.hayFirma = false;
    return new Promise<string | null>(resolve => {
      this.resolverFirma = resolve;
      this.modalFirmaAbierta = true;
      this.cdRef.detectChanges();
    });
  }

  prepararCanvasFirma() {
    this.canvasFirma = document.getElementById('canvasFirmaSalida') as HTMLCanvasElement | null;
    this.limpiarFirma();
  }

  limpiarFirma() {
    const c = this.canvasFirma;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    this.hayFirma = false;
  }

  private puntoDeFirma(ev: PointerEvent) {
    const c = this.canvasFirma!;
    const r = c.getBoundingClientRect();
    return {
      x: (ev.clientX - r.left) * (c.width / r.width),
      y: (ev.clientY - r.top) * (c.height / r.height)
    };
  }

  iniciarTrazo(ev: PointerEvent) {
    const ctx = this.canvasFirma?.getContext('2d');
    if (!this.canvasFirma || !ctx) return;
    ev.preventDefault();
    this.canvasFirma.setPointerCapture?.(ev.pointerId);

    const p = this.puntoDeFirma(ev);
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0f172a';
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x + 0.1, p.y + 0.1);
    ctx.stroke();

    this.dibujando = true;
    this.hayFirma = true;
  }

  trazar(ev: PointerEvent) {
    const ctx = this.canvasFirma?.getContext('2d');
    if (!this.dibujando || !this.canvasFirma || !ctx) return;
    ev.preventDefault();
    const p = this.puntoDeFirma(ev);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }

  terminarTrazo() {
    this.dibujando = false;
  }

  confirmarFirma() {
    if (!this.canvasFirma || !this.hayFirma) return;
    this.cerrarModalFirma(this.canvasFirma.toDataURL('image/png'));
  }

  /** Botón de la esquina: cierra la pantalla sin firmar. */
  omitirFirma() {
    this.cerrarModalFirma(null);
  }

  private cerrarModalFirma(firma: string | null, esperarCierre: boolean = true) {
    const resolver = this.resolverFirma;
    this.resolverFirma = null;
    if (esperarCierre) {
      // El cierre lo provoca el código: el próximo didDismiss es de ESTE cierre y no debe cancelar nada
      this.esperandoCierreModal = new Promise<void>(res => { this.terminarEsperaCierre = res; });
    }
    this.modalFirmaAbierta = false;
    this.dibujando = false;
    this.cdRef.detectChanges();
    resolver?.(firma);
  }

  alCerrarseModalFirma() {
    // Cierre provocado por el código (confirmar / cancelar): solo avisa que ya terminó de cerrarse
    if (this.terminarEsperaCierre) {
      const fin = this.terminarEsperaCierre;
      this.terminarEsperaCierre = null;
      this.esperandoCierreModal = null;
      this.modalFirmaAbierta = false;
      fin();
      return;
    }

    // Cierre hecho por el usuario (por ejemplo, gesto de atrás): cuenta como firma cancelada
    if (this.resolverFirma) this.cerrarModalFirma(null, false);
    this.modalFirmaAbierta = false;
  }

  /**
   * Pide las DOS firmas del despacho ANTES de registrarlo, una después de otra:
   *   1) quien ENTREGA (el usuario que registra el despacho)  -> firma_entrega
   *   2) el CLIENTE / proveedor que recibe                    -> firma_cliente
   * Ambas son obligatorias: si se cancela cualquiera devuelve null y el despacho no se registra.
   * Las firmas se guardan dentro de los cilindros de la salida (primer cilindro), sin migración.
   */
  private async pedirFirmasAntes(
    resumen: { etiqueta: string; nombre: string; items: { izq: string; der?: string }[]; total: string },
    nombreEntrega: string
  ): Promise<{ entrega: string; cliente: string; fecha: string } | null> {
    const entrega = await this.pedirFirmaCliente({
      titulo: 'Firma de quien entrega',
      intro: 'Quien entrega los cilindros firma en la pantalla antes de registrar el despacho (paso 1 de 2).',
      etiqueta: 'Entregado por',
      nombre: nombreEntrega || 'Usuario',
      items: resumen.items,
      total: resumen.total,
      textoSalir: 'Cancelar'
    });
    if (!entrega) return null;

    const cliente = await this.pedirFirmaCliente({
      titulo: 'Firma del cliente',
      intro: `El ${resumen.etiqueta.toLowerCase()} confirma la recepción de los cilindros firmando en la pantalla (paso 2 de 2). Al confirmar se registra el despacho.`,
      etiqueta: resumen.etiqueta,
      nombre: resumen.nombre,
      items: resumen.items,
      total: resumen.total,
      textoSalir: 'Cancelar'
    });
    if (!cliente) return null;

    return { entrega, cliente, fecha: new Date().toISOString() };
  }

  // ===================== PRÉSTAMO =====================

  elegirModoPrestamo(modo: 'NINGUNO' | 'HORAS' | 'DIAS') {
    this.prestamoDecidido = true;
    if (this.modoPrestamo === modo && modo !== 'NINGUNO') return;
    this.modoPrestamo = modo;
    this.cantidadPrestamo = null; // las horas y los días no se mezclan
    if (modo === 'NINGUNO') {
      // Sin préstamo no hay garantía
      this.conGarantia = false;
      this.decisionGarantia = null;
      this.montoTotal = null;
      this.garantiaMonto = null;
      this.garantiaNota = '';
    }
    this.recalcularPrestamo();
  }

  // Lee el valor escrito en el campo de cantidad (vacío = sin cantidad)
  onCantidadPrestamoInput(event: any) {
    const texto = String(event?.detail?.value ?? '').trim();
    this.cantidadPrestamo = texto === '' ? null : Number(texto);
    this.recalcularPrestamo();
  }

  elegirCantidadPrestamo(n: number) {
    this.cantidadPrestamo = this.cantidadPrestamo === n ? null : n;
    this.recalcularPrestamo();
  }

  get opcionesCantidad(): number[] {
    return this.modoPrestamo === 'HORAS' ? this.opcionesHoras : this.opcionesDias;
  }

  textoUnidad(n: number): string {
    if (this.modoPrestamo === 'HORAS') return n === 1 ? 'hora' : 'horas';
    return n === 1 ? 'día' : 'días';
  }

  // Calcula el vencimiento y los avisos. Se llama solo cuando algo cambia.
  recalcularPrestamo() {
    this.vencimiento = null;
    this.avisosPlan = [];

    const q = this.cantidadPrestamo;
    if (this.modoPrestamo === 'NINGUNO' || q === null || !Number.isInteger(q) || q < 1) return;
    if (q > (this.modoPrestamo === 'HORAS' ? 720 : 365)) return;

    const base = this.fechaBasePrestamo ? new Date(this.fechaBasePrestamo) : new Date(this.ahoraFormulario);

    let venc: Date;
    if (this.modoPrestamo === 'HORAS') {
      // Por horas: vence exactamente a las X horas de la salida
      venc = new Date(base.getTime() + q * 3600000);
    } else {
      // Por días: vence a la misma hora de la salida, N días después (1 día = 24 horas exactas)
      venc = new Date(base.getFullYear(), base.getMonth(), base.getDate() + q, base.getHours(), base.getMinutes(), 0);
    }

    this.vencimiento = venc;
    this.avisosPlan = this.calcularAvisos(venc, q);
  }

  /**
   * Reglas de aviso (solo se programan los que aún están por venir):
   *  - Por días, 5 o más: 2 días antes, 1 día antes y 1 hora antes de que se cumpla el plazo.
   *  - Por días, de 2 a 4: 1 día antes y 1 hora antes de que se cumpla el plazo.
   *  - Por 1 día: 1 hora antes de que se cumplan las 24 horas.
   *  - Por horas (3 o más): 1 hora antes y al vencer. Por menos de 3 horas: 30 minutos antes y al vencer.
   * Los avisos de "días antes" salen a las 9:00 a. m.
   */
  private calcularAvisos(venc: Date, q: number): { cuando: Date; texto: string }[] {
    const lista: { cuando: Date; texto: string }[] = [];
    const nueveAM = (diasAntes: number) =>
      new Date(venc.getFullYear(), venc.getMonth(), venc.getDate() - diasAntes, 9, 0, 0);

    if (this.modoPrestamo === 'HORAS') {
      if (q >= 3) lista.push({ cuando: new Date(venc.getTime() - 3600000), texto: '1 hora antes' });
      else lista.push({ cuando: new Date(venc.getTime() - 1800000), texto: '30 minutos antes' });
      lista.push({ cuando: new Date(venc), texto: 'Al vencer' });
    } else {
      if (q >= 5) lista.push({ cuando: nueveAM(2), texto: '2 días antes' });
      if (q >= 2) lista.push({ cuando: nueveAM(1), texto: '1 día antes' });
      lista.push({ cuando: new Date(venc.getTime() - 3600000), texto: '1 hora antes de vencer' });
    }

    const ahora = Date.now();
    return lista.filter(a => a.cuando.getTime() > ahora);
  }

  // Formato AAAA-MM-DD (columna de tipo date en Supabase), con fecha local
  private aFechaISO(v: Date): string {
    const mm = String(v.getMonth() + 1).padStart(2, '0');
    const dd = String(v.getDate()).padStart(2, '0');
    return `${v.getFullYear()}-${mm}-${dd}`;
  }

  // ---------------- Garantía ----------------
  /** Elegir "Con garantía" (true) o "Sin garantía" (false). Es obligatorio elegir una de las dos. */
  elegirGarantia(con: boolean) {
    this.decisionGarantia = con ? 'SI' : 'NO';
    this.conGarantia = con;
    if (!con) {
      this.montoTotal = null;
      this.garantiaMonto = null;
      this.garantiaNota = '';
    }
  }

  onMontoTotalInput(event: any) {
    const texto = String(event?.detail?.value ?? '').trim();
    this.montoTotal = texto === '' ? null : Number(texto);
  }

  // Lo que falta por pagar = monto total - monto dejado a cuenta
  get garantiaRestante(): number | null {
    if (this.montoTotal === null || this.garantiaMonto === null) return null;
    return Math.round((this.montoTotal - this.garantiaMonto) * 100) / 100;
  }

  get simboloMoneda(): string {
    return this.garantiaMoneda === 'USD' ? 'US$' : 'S/';
  }

  formatoMonto(n: number | null): string {
    return n === null || !isFinite(n) ? '—' : `${this.simboloMoneda} ${n.toFixed(2)}`;
  }

  // Texto que se incluye en el aviso al cliente
  get textoPago(): string {
    return `Monto total: ${this.formatoMonto(this.montoTotal)}. ` +
           `Dejó a cuenta: ${this.formatoMonto(this.garantiaMonto)}. ` +
           `Resta: ${this.formatoMonto(this.garantiaRestante)}.`;
  }

  onGarantiaMontoInput(event: any) {
    const texto = String(event?.detail?.value ?? '').trim();
    this.garantiaMonto = texto === '' ? null : Number(texto);
  }

  limpiarFormulario() {
    this.firmaCliente = '';
    this.firmaFecha = '';
    this.firmaEntrega = '';
    this.firmaEntregaFecha = '';
    this.listaCilindros = [];
    this.estado = '';
    this.condicionesEnvio = { ph: false, valvula: false };
    this.motivoDevolucion = '';
    this.motivoDetalle = '';
    this.decisionGarantia = null;
    this.personaRecojo = '';
    this.dniRecojo = '';
    this.cilindroEncontrado = null;
    this.serieActual = '';
    this.metodoIdentificacion = 'manual';
    this.trazaIAActual = null;
    this.entidadSeleccionadaId = null;
    this.proveedorSeleccionadoId = null;
    this.almacenId = null;
    this.almacenDestinoId = null;
    this.modoPrestamo = 'NINGUNO';
    this.cantidadPrestamo = null;
    this.fechaBasePrestamo = null;
    this.ahoraFormulario = new Date();
    this.avisosGuardados = null;
    this.vencimientoGuardadoISO = null;
    this.conGarantia = false;
    this.montoTotal = null;
    this.garantiaMonto = null;
    this.garantiaMoneda = 'PEN';
    this.garantiaNota = '';
    this.garantiaEstadoActual = null;
    this.decisionGarantia = null;
    this.prestamoDecidido = false;
    this.recalcularPrestamo();
    this.origenActualNombre = '';
    this.origenActualEntidadNombre = '';
    this.origenActualEntidadId = null;
    this.origenActualFecha = null;
  }

  irAHistorialSalidas() {
    this.router.navigate(['/historial-salidas']);
  }

  /**
   * Arreglo rápido para cilindros sin almacén registrado: indica desde qué
   * almacén sale ESTE cilindro. Se guarda en el registro de la salida (como
   * almacén de origen), no en la tabla `cilindros`.
   */
  async asignarAlmacenOrigen() {
    if (!this.cilindroEncontrado || !this.almacenAsignacionId) return;

    this.aplicarOrigenResuelto(this.almacenAsignacionId, null, null);
    this.origenActualEntidadNombre = this.razonSocial;
    this.almacenAsignacionId = null;
    this.mostrarToast('Almacén de origen asignado a este cilindro.', 'success');
    this.cdRef.detectChanges();
  }
}