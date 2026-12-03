import { Component, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import { MENSAJE_ESCANER_DESCARGANDO, prepararEscanerQR } from '../services/escaner-qr';
import { IdentificacionFotoService } from '../services/identificacion-foto';
import { TrazaIA } from '../services/detector-cilindros';
import {
  IonHeader,
  IonToolbar,
  IonTitle,
  IonContent,
  IonButton,
  IonButtons,
  IonBackButton,
  IonItem,
  IonLabel,
  IonInput,
  IonSelect,
  IonSelectOption,
  IonTextarea,
  IonSpinner,
  IonIcon,
  IonCard,
  IonCardContent,
  IonModal,
  IonSearchbar,
  IonList,
  IonCheckbox,
  IonDatetime,
  IonFooter,
  AlertController,
  ToastController
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { jsPDF } from 'jspdf';
import {
  downloadOutline,
  searchOutline,
  alertCircleOutline,
  checkmarkCircleOutline,
  businessOutline,
  personOutline,
  timeOutline,
  checkmarkDoneOutline,
  cubeOutline,
  listOutline,
  chevronForwardOutline,
  calendarOutline,
  cameraOutline,
  logoWhatsapp,
  mailOutline,
  cashOutline,
  layersOutline, closeCircleOutline, chevronDownOutline,
  waterOutline, qrCodeOutline, documentTextOutline, printOutline, openOutline, trashOutline, swapHorizontalOutline, phonePortraitOutline, closeOutline } from 'ionicons/icons';
import { SupabaseService } from '../services/supabase';
import { ExportadorArchivosService } from '../services/exportador-archivos';
import { Capacitor } from '@capacitor/core';
import { normalizarSerie, obtenerEstado, cargarEstados, haSalido, EstadoCilindro } from '../services/cilindro-estado';

/** Una fila de la tabla en tiempo real del recojo de cilindros de proveedor. */
interface FilaProveedor {
  serie: string;
  tipo_gas: string;
  capacidad: string;
  codigo: string;          // código de producto (sale solo de la tabla codigos_productos)
  estado: 'Lleno' | 'Vacío';
  condicion: string;       // si viene vacío: Rechazado, Fuga por vástago, P.H vencido
  paraPH: boolean;         // el cilindro se dejó con el proveedor para su prueba hidrostática
  fechaPH: string;         // 'YYYY-MM-DD', obligatoria si paraPH
  marca: string;
  anio: string;
  phActual: string;        // P.H que ya tiene registrada el cilindro
  fechaSalida: string;     // cuándo salió
  lugar: string;           // a dónde / con quién salió
  servicios: { clave: string; nombre: string; marcado: boolean; costo: any; marca: string }[];   // motivos del servicio si viene vacío
  datos: any;              // fila del inventario (para la orden de servicio)
}

/** Un cilindro de la lista del recojo de cliente (se pueden recoger varios a la vez). */
interface ItemRecojo {
  ficha: any;              // inventario + último movimiento (+ préstamo y pago)
  cliente: string;         // a quién / a dónde salió (editable)
  origen: string;          // nombre resuelto de su última salida (solo para mostrar)
  estado: string;          // Vacío, Lleno, Devolucion, Con Fuga / Dañado, Para Mantenimiento
  servicios: { clave: string; nombre: string; marcado: boolean; costo: any; marca: string }[];
  metodo: 'manual' | 'qr' | 'foto' | 'lista';
  traza: TrazaIA | null;
  abierto?: boolean;       // tarjeta desplegada para completar cliente, estado y servicios
  propiedadManual?: boolean;   // el usuario eligió a mano de quién es el cilindro (manda sobre la detección)
  propiedad?: string;      // texto de propiedad encontrado en su ingreso original
  esDeElectrametal?: boolean;   // el cilindro es de ELECTRAMETAL: no lleva orden de servicio, es una devolución
}

@Component({
  selector: 'app-recojo',
  templateUrl: './recojo.html',
  styleUrls: ['./recojo.scss'],
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonContent,
    IonButton,
    IonButtons,
    IonBackButton,
    IonItem,
    IonLabel,
    IonInput,
    IonSelect,
    IonSelectOption,
    IonTextarea,
    IonSpinner,
    IonIcon,
    IonCard,
    IonCardContent,
    IonModal,
    IonSearchbar,
    IonList,
    IonCheckbox,
    IonDatetime,
    IonFooter
  ]
})
export class RecojoComponent {

  // Datos de la empresa (misma que en Salida / Ingreso)
  razonSocial: string = 'ELECTRAMETAL NORPERU SAC';
  rucProveedor: string = '20536193805';

  cargando: boolean = false;
  buscando: boolean = false;
  cancelandoSaldo: boolean = false;

  // Almacenes disponibles para elegir a cuál regresa el cilindro
  listaAlmacenes: any[] = [];
  almacenDestinoId: number | null = null;

  // --- Recojo de cilindros de proveedor ---
  modoRecojo: 'cliente' | 'proveedor' = 'cliente';
  listaProveedores: any[] = [];
  proveedorId: any = null;
  almacenProveedor: string = '';          // nombre del almacén del proveedor donde se dejaron
  codigosProducto: any[] = [];            // tabla codigos_productos (tipo de gas + capacidad -> código)
  filasProveedor: FilaProveedor[] = [];
  readonly condicionesVacio = ['Rechazado', 'Fuga por vástago', 'P.H vencido'];

  // Cilindros que se están recogiendo (se pueden recoger VARIOS a la vez). Cada uno se agrega
  // buscándolo, escaneándolo o eligiéndolo de la lista, y solo entra si figura como salido
  // (su último movimiento es una salida): ver hayCilindrosValidos().
  cilindrosRecojo: ItemRecojo[] = [];

  // --- Picker: cilindros que salieron y aún no se recogen. Se arma con el
  // último movimiento de cada serie en los historiales (ingresos, salidas y
  // recojos), así que aparecen acá todos los que de verdad salieron.
  modalListaAbierto: boolean = false;
  cargandoLista: boolean = false;
  cilindrosEnSalida: any[] = [];
  cilindrosEnSalidaFiltrados: any[] = [];
  terminoBusquedaLista: string = '';
  private salidaProvPorSerie = new Map<string, any>();   // serie -> id de la salida (a proveedor) más reciente
  fechaFiltroLista: string = '';   // 'YYYY-MM-DD' de la salida; vacío = todas las fechas

  // Cómo se identificó el cilindro (foto, QR, lista o a mano) y, si fue por
  // foto, la traza de la IA. Se guarda en el reingreso que deja el recojo.
  metodoIdentificacion: 'manual' | 'qr' | 'foto' | 'lista' = 'manual';
  trazaIAActual: TrazaIA | null = null;

  recojo = {
    codigo_qr: '',
    observaciones: ''
  };

  // --- Orden de servicio: se genera sola al registrar el recojo. Los motivos se
  // marcan con una X y pueden ser varios en un mismo cilindro. En "Cambio de
  // válvula" solo se elige el tipo de marca (China o Americana).
  serviciosRecojo: { clave: string; nombre: string; marcado: boolean; costo: any; marca: string }[] = [
    { clave: 'valvula', nombre: 'Cambio de válvula', marcado: false, costo: null, marca: '' },
    { clave: 'ph', nombre: 'Prueba hidrostática - P.H', marcado: false, costo: null, marca: '' },
    { clave: 'limpieza', nombre: 'Limpieza de cilindro', marcado: false, costo: null, marca: '' },
    { clave: 'pintado', nombre: 'Pintado de cilindro', marcado: false, costo: null, marca: '' }
  ];

  // --- Historial de recojos por día (calendario) ---
  modalHistorialAbierto: boolean = false;
  cargandoHistorial: boolean = false;
  fechaHistorial: string = '';      // 'YYYY-MM-DD' del día elegido en el calendario
  fechaMaxHistorial: string = '';   // hoy: no se pueden elegir días futuros
  recojosDelDia: any[] = [];
  gruposDelDia: any[] = [];              // un elemento por recojo (los cilindros recogidos juntos cuentan como uno)
  modalDetalleAbierto = false;           // detalle de un recojo (todos sus cilindros)
  detalleGrupo: any = null;
  terminoHistorial: string = '';          // texto del buscador del historial (serie o cliente)
  private cargaHistorialSeq = 0;          // evita que una respuesta vieja pise a una más nueva

  // --- Vista previa del PDF de la orden de servicio (desde el historial) ---
  modalPdfAbierto: boolean = false;
  pdfUrl: SafeResourceUrl | null = null;
  private pdfBlobUrl: string | null = null;
  // Vista de la orden dentro de la app (en Android el visor de PDF no funciona dentro de la pantalla)
  ordenVista: any = null;
  vistaFecha: string = '';
  vistaServicios: { nombre: string; costo: string }[] = [];
  vistaOrdenes: { serie: string; gas: string; capacidad: string; estado: string; servicios: { nombre: string; costo: string }[] }[] = [];
  vistaTotal: string = '';
  vistaFilas: { t: string; v: string }[] = [];
  vistaPagoFilas: { t: string; v: string }[] = [];
  ordenPdfActual: any = null;   // público: el visor lo usa para el título
  // Algunos navegadores / WebView no muestran PDFs dentro de la pantalla (salen en blanco)
  pdfInlineSoportado: boolean = !Capacitor.isNativePlatform() && (navigator as any).pdfViewerEnabled !== false;

  // --- Firma del cliente en pantalla (validación de confirmación) ---
  modalFirmaAbierta: boolean = false;
  ordenPorFirmar: any = null;
  hayFirma: boolean = false;
  private canvasFirma: HTMLCanvasElement | null = null;
  private dibujando: boolean = false;
  private resolverFirma: ((firma: string | null) => void) | null = null;

  constructor(
    private supabase: SupabaseService,
    private toastController: ToastController,
    private alertController: AlertController,
    private router: Router,
    private cdRef: ChangeDetectorRef,
    private identificacionFoto: IdentificacionFotoService,
    private sanitizer: DomSanitizer,
    private archivos: ExportadorArchivosService
  ) {
    addIcons({layersOutline,closeCircleOutline,chevronDownOutline,closeOutline,swapHorizontalOutline,phonePortraitOutline,documentTextOutline,printOutline,openOutline,trashOutline,searchOutline,qrCodeOutline,cameraOutline,timeOutline,personOutline,businessOutline,calendarOutline,cashOutline,cubeOutline,checkmarkDoneOutline,waterOutline,chevronForwardOutline,downloadOutline,alertCircleOutline,checkmarkCircleOutline,listOutline,logoWhatsapp,mailOutline});
    this.cargarLogoPdf();
  }

  /** Logo de la empresa para los PDF: se carga una vez como imagen y se reutiliza en cada documento. */
  logoPdf: { data: string; w: number; h: number } | null = null;

  private cargarLogoPdf() {
    const img = new Image();
    img.onload = () => {
      try {
        // Se reduce a máx. 300 px de ancho para que el PDF no pese de más
        const escala = Math.min(1, 300 / img.naturalWidth);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.naturalWidth * escala);
        canvas.height = Math.round(img.naturalHeight * escala);
        canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
        this.logoPdf = { data: canvas.toDataURL('image/png'), w: canvas.width, h: canvas.height };
      } catch {
        this.logoPdf = null;   // si falla, el PDF sale sin logo
      }
    };
    img.onerror = () => { this.logoPdf = null; };
    img.src = 'assets/icon/logo_ele.png';
  }

  ionViewWillEnter() {
    this.cargarAlmacenes();
    this.cargarProveedoresYCodigos();
  }

  // =====================================================================
  //  RECOJO DE CILINDROS DE PROVEEDOR
  // =====================================================================

  private async cargarProveedoresYCodigos() {
    try {
      const { data } = await this.supabase.supabase
        .from('proveedores')
        .select('id, razon_social, ruc, telefono, email')
        .order('razon_social', { ascending: true });
      this.listaProveedores = data || [];
    } catch (err) {
      console.warn('No se pudieron leer los proveedores:', err);
    }

    try {
      const { data, error } = await this.supabase.supabase.from('codigos_productos').select('*');
      if (error) console.warn('No se pudo leer la tabla codigos_productos:', error.message);
      else this.codigosProducto = data || [];
    } catch (err) {
      console.warn('No se pudo leer la tabla codigos_productos:', err);
    }
  }

  cambiarModo(modo: 'cliente' | 'proveedor') {
    if (this.modoRecojo === modo) return;
    this.modoRecojo = modo;
    this.resetFormulario();
    this.filasProveedor = [];
    this.proveedorId = null;
    this.almacenProveedor = '';
    this.cdRef.detectChanges();
  }

  get hoyISO(): string {
    return this.fechaLocalISO(new Date());
  }

  private claveTexto(v: any): string {
    return String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/³/g, '3').replace(/\s+/g, '').toUpperCase();
  }

  /** Código de producto según el tipo de gas y la capacidad del cilindro (tabla codigos_productos). */
  private codigoProductoDe(inv: any): string {
    const gas = this.claveTexto(inv?.tipo_gas);
    const cap = this.claveTexto(this.capacidadTexto(inv));
    const fila = this.codigosProducto.find(c => this.claveTexto(c.tipo_gas) === gas && this.claveTexto(c.capacidad) === cap);
    return fila?.codigo ? String(fila.codigo) : '';
  }

  /** Arma la fila de la tabla de proveedor con los datos del inventario y su último movimiento. */
  private async armarFilaProveedor(inv: any, estado: EstadoCilindro): Promise<FilaProveedor> {
    const lugarTexto = await this.resolverNombreCliente(estado);
    return {
      serie: inv.numero_serie,
      tipo_gas: inv.tipo_gas || '',
      capacidad: this.capacidadTexto(inv),
      codigo: this.codigoProductoDe(inv),
      estado: 'Lleno',
      condicion: '',
      paraPH: false,
      fechaPH: '',
      marca: inv.marca || '',
      anio: inv.anio_fabricacion ? String(inv.anio_fabricacion) : '',
      phActual: inv.ph ? String(inv.ph) : '',
      fechaSalida: estado.fecha ? new Date(estado.fecha).toLocaleDateString('es-PE') : '',
      lugar: lugarTexto === 'Cliente no especificado' ? '' : lugarTexto,
      servicios: this.serviciosRecojo.map(sv => ({ ...sv, marcado: false, costo: null, marca: '' })),
      datos: inv
    };
  }

  cargandoSalidasProv: boolean = false;

  /**
   * Trae de una vez los cilindros de UNA salida a este proveedor (los que siguen sin recogerse),
   * en lugar de escanearlos uno por uno. Lista las salidas del proveedor y se elige cuál recoger.
   */
  async traerCilindrosDeSalidaProveedor() {
    if (this.cargandoSalidasProv) return;
    if (!this.proveedorId) {
      this.mostrarToast('Elige primero el proveedor.', 'warning');
      return;
    }

    this.cargandoSalidasProv = true;
    this.cdRef.detectChanges();

    try {
      const db = this.supabase.supabase;

      // Las salidas a proveedor no tienen cliente; cada cilindro lleva el id del proveedor al que se envió
      const { data, error } = await db
        .from('salida_cilindros')
        .select('id, created_at, cilindros_egresados')
        .is('cliente_id', null)
        .order('created_at', { ascending: false })
        .limit(300);
      if (error) throw error;

      const estados = await cargarEstados(db);
      const porSerie = new Map<string, EstadoCilindro>();
      (Array.from(estados.values()) as EstadoCilindro[]).forEach(e => porSerie.set(normalizarSerie(e.serie), e));
      const enTabla = new Set(this.filasProveedor.map(f => normalizarSerie(f.serie)));

      const opciones = (data || []).map((sal: any) => {
        const items = (Array.isArray(sal.cilindros_egresados) ? sal.cilindros_egresados : [])
          .filter((x: any) => String(x?.destino_proveedor_id ?? '') === String(this.proveedorId));
        const series: string[] = items
          .map((x: any) => normalizarSerie(x?.numero_serie || x?.numeroSerie || x?.serie || ''))
          .filter((x: string) => !!x);
        const pendientes = series.filter(sr => {
          const e = porSerie.get(sr);
          return !!e && haSalido(e) && !enTabla.has(sr);
        });
        return { id: sal.id, fecha: new Date(sal.created_at), total: series.length, pendientes };
      }).filter((o: any) => o.pendientes.length > 0);

      if (opciones.length === 0) {
        await this.mostrarAlerta('Sin salidas pendientes', 'No hay cilindros pendientes de recoger en las salidas a este proveedor.');
        return;
      }

      const alert = await this.alertController.create({
        header: 'Salidas a este proveedor',
        message: 'Elige la salida: se agregan a la tabla todos sus cilindros que siguen sin recogerse.',
        inputs: opciones.map((o: any, i: number) => ({
          type: 'radio' as const,
          label: `${this.fmtFechaCorta(o.fecha)} · ${o.pendientes.length} por recoger` +
            (o.pendientes.length !== o.total ? ` (de ${o.total})` : ''),
          value: o.id,
          checked: i === 0
        })),
        buttons: [
          { text: 'Cancelar', role: 'cancel' },
          { text: 'Agregar', role: 'confirm' }
        ]
      });
      await alert.present();
      const res = await alert.onDidDismiss();
      if (res.role !== 'confirm') return;

      const elegida = opciones.find((o: any) => o.id === res.data?.values);
      if (!elegida) return;

      const inventario = await this.buscarInventarioPorSeries(elegida.pendientes);
      const nuevas: FilaProveedor[] = [];
      const sinInventario: string[] = [];
      for (const sr of elegida.pendientes) {
        const est = porSerie.get(sr);
        const inv = inventario.get(sr);
        if (!est || !inv) { sinInventario.push(sr); continue; }

        // Si la salida ya indicó el almacén donde se dejaron, se propone solo
        if (!this.almacenProveedor && est.almacenDestinoId) {
          const alm = this.listaAlmacenes.find((a: any) => a.id === est.almacenDestinoId);
          if (alm) this.almacenProveedor = alm.nombre;
        }
        nuevas.push(await this.armarFilaProveedor(inv, est));
      }
      this.filasProveedor = [...this.filasProveedor, ...nuevas];

      this.mostrarToast(
        `Se agregaron ${nuevas.length} cilindro(s) de la salida.` +
        (sinInventario.length ? ` No se encontraron en el inventario: ${sinInventario.join(', ')}.` : ''),
        sinInventario.length ? 'warning' : 'success'
      );
    } catch (err: any) {
      console.error('Error al traer los cilindros de la salida:', err);
      this.mostrarToast('No se pudo cargar las salidas del proveedor: ' + (err?.message || ''), 'danger');
    } finally {
      this.cargandoSalidasProv = false;
      this.cdRef.detectChanges();
    }
  }

  private fmtFechaCorta(d: Date): string {
    return isNaN(d.getTime())
      ? '-'
      : `${d.toLocaleDateString('es-PE')} ${d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: true })}`;
  }

  /** Agrega el cilindro escrito / escaneado a la tabla; ya trae solo su gas, código, serie y capacidad. */
  private async agregarCilindroProveedor(serieEscrita: string) {
    this.buscando = true;
    this.cdRef.detectChanges();

    try {
      const serie = normalizarSerie(serieEscrita);
      const inv = (await this.buscarInventarioPorSeries([serie])).get(serie);

      if (!inv) {
        await this.mostrarAlerta('No encontrado', 'No se encontró ningún cilindro con esa serie.');
        return;
      }

      if (this.filasProveedor.some(f => normalizarSerie(f.serie) === serie)) {
        this.mostrarToast('Ese cilindro ya está en la tabla.', 'warning');
        this.recojo.codigo_qr = '';
        return;
      }

      const estado = await obtenerEstado(this.supabase.supabase, inv.numero_serie);
      if (!haSalido(estado)) {
        await this.mostrarAlerta(
          'No se puede recoger',
          `El cilindro ${inv.numero_serie} figura EN ALMACÉN (último movimiento: ${estado.movimiento || 'ninguno'}), no ha salido. Primero debe registrarse su Salida.`
        );
        return;
      }

      // Si la salida ya indicó el almacén donde se dejaron, se propone solo
      if (!this.almacenProveedor && estado.almacenDestinoId) {
        const alm = this.listaAlmacenes.find((a: any) => a.id === estado.almacenDestinoId);
        if (alm) this.almacenProveedor = alm.nombre;
      }

      const fila = await this.armarFilaProveedor(inv, estado);
      this.filasProveedor = [...this.filasProveedor, fila];
      this.recojo.codigo_qr = '';

      if (!fila.codigo && this.codigosProducto.length > 0) {
        this.mostrarToast('Este cilindro no tiene código de producto en la tabla de códigos.', 'warning');
      }
    } catch (err: any) {
      console.error('Error al agregar el cilindro del proveedor:', err);
      this.mostrarToast('Error al buscar el cilindro: ' + (err?.message || ''), 'danger');
    } finally {
      this.buscando = false;
      this.cdRef.detectChanges();
    }
  }

  /** Costo total de los servicios marcados en un cilindro vacío. */
  costoFila(f: { servicios: FilaProveedor['servicios'] }): number {
    return f.servicios.filter(s => s.marcado).reduce((t, s) => t + (Number(s.costo) || 0), 0);
  }

  /** Servicios marcados de un cilindro, con el formato de la orden de servicio (o solo "Llenado"). */
  private serviciosDeFila(f: { servicios: FilaProveedor['servicios'] }): { nombre: string; detalle: string; costo: number }[] {
    const marcados = f.servicios.filter(s => s.marcado).map(s => ({
      nombre: s.nombre,
      detalle: s.clave === 'valvula' ? s.marca : '',
      costo: Number(s.costo) || 0
    }));
    return marcados.length > 0 ? marcados : [{ nombre: 'Llenado', detalle: '', costo: 0 }];
  }

  /** El recojo viene de un proveedor (cilindros de ELECTRAMETAL que se mandaron a llenar). */
  esRecojoProveedor(r: any): boolean {
    return String(r?.observaciones || '').startsWith('Recojo de proveedor');
  }

  /** Todos los recojos del historial tienen su documento: orden de servicio o DEVOLUCIÓN (con sus firmas). */
  sinDocumento(_r: any): boolean {
    return false;
  }

  /** Los recojos de proveedor recibidos llenos no tienen orden de servicio (solo los vacíos). */
  sinOrdenServicio(r: any): boolean {
    const deProveedor = String(r?.observaciones || '').startsWith('Recojo de proveedor');
    if (deProveedor) return r?.estado === 'Lleno';
    // Cuando el cliente devuelve lo que le prestaron no hay orden de servicio, solo la devolución
    return r?.estado === 'Devolucion';
  }

  /**
   * Título del documento según el tipo de salida del recojo:
   *  - DEVOLUCIÓN: cilindro de ELECTRAMETAL (préstamo/asignación a un cliente) o cilindro de ELECTRAMETAL enviado a proveedor.
   *  - ORDEN DE SERVICIO: solo cuando el cilindro es propiedad del cliente.
   */
  tituloDoc(o: any, mayusculas = true): string {
    const texto = o?.tipoDoc === 'DEVOLUCION' ? 'Devolución' : 'Orden de servicio';
    return mayusculas ? texto.toUpperCase() : texto;
  }

  elegirEstado(f: FilaProveedor, estado: 'Lleno' | 'Vacío') {
    f.estado = estado;
    this.alCambiarEstadoFila(f);
  }

  alCambiarEstadoFila(f: FilaProveedor) {
    if (f.estado === 'Lleno') f.condicion = '';
  }

  /** Si se dejó para P.H, queda sola la condición "se recoge lleno y con su P.H" y la fecha es obligatoria. */
  alternarParaPH(f: FilaProveedor, marcado: boolean) {
    f.paraPH = marcado;
    if (marcado) {
      f.estado = 'Lleno';
      f.condicion = 'Se recoge lleno y con su P.H';
    } else {
      f.condicion = '';
      f.fechaPH = '';
    }
  }

  quitarFila(i: number) {
    this.filasProveedor = this.filasProveedor.filter((_, idx) => idx !== i);
  }

  /** Total de la tabla: cilindros, llenos / vacíos y cuántos de cada tipo de gas. */
  get resumenProveedor(): string {
    const porGas = new Map<string, number>();
    this.filasProveedor.forEach(f => {
      const g = (f.tipo_gas || 'SIN GAS').toUpperCase();
      porGas.set(g, (porGas.get(g) || 0) + 1);
    });
    const llenos = this.filasProveedor.filter(f => f.estado === 'Lleno').length;
    const gases = Array.from(porGas.entries()).map(([g, n]) => `${g}: ${n}`).join(' · ');
    return `Total: ${this.filasProveedor.length} cilindro(s) · Llenos: ${llenos} · Vacíos: ${this.filasProveedor.length - llenos}` + (gases ? ` · ${gases}` : '');
  }

  private fmtFechaISO(iso: string): string {
    const [a, m, d] = String(iso || '').split('-');
    return a && m && d ? `${d}/${m}/${a}` : '-';
  }

  /** Orden única (para WhatsApp / correo) que reúne las órdenes de todos los cilindros del recojo. */
  private ordenCombinada(ordenes: any[]): any {
    const varias = ordenes.length > 1;
    return {
      ...ordenes[0],
      serie: ordenes.map(o => o.serie).join(', '),
      servicios: ordenes.flatMap(o => o.servicios.map((sv: any) => ({
        ...sv,
        nombre: varias ? `${o.serie} · ${sv.nombre}` : sv.nombre
      }))),
      total: ordenes.reduce((t, o) => t + o.total, 0)
    };
  }

  private async ofrecerOrdenesProveedor(ordenes: any[]) {
    const varias = ordenes.length > 1;
    const alert = await this.alertController.create({
      header: 'Recojo registrado',
      message: varias ? `Se generaron ${ordenes.length} documentos de devolución.` : 'Se generó su documento de devolución.',
      backdropDismiss: false,
      buttons: [
        {
          text: varias ? 'Devoluciones (un solo PDF / imprimir)' : 'Devolución (PDF / imprimir)',
          handler: () => { this.descargarOrdenServicio(this.ordenConLista(ordenes)); return false; }
        },
        {
          text: varias ? 'Enviar devoluciones por WhatsApp' : 'Enviar devolución por WhatsApp',
          handler: () => { this.enviarOrdenWhatsapp(this.ordenCombinada(ordenes)); return false; }
        },
        {
          text: varias ? 'Enviar devoluciones por correo' : 'Enviar devolución por correo',
          handler: () => { this.enviarOrdenCorreo(this.ordenCombinada(ordenes)); return false; }
        },
        { text: 'Cerrar', role: 'cancel' }
      ]
    });
    await alert.present();
  }

  async guardarRecojoProveedor() {
    if (this.cargando) return;

    const prov = this.listaProveedores.find((p: any) => p.id === this.proveedorId);
    if (!prov) { this.mostrarToast('Elige el proveedor.', 'warning'); return; }
    if (!this.almacenProveedor.trim()) { this.mostrarToast('Indica el nombre del almacén del proveedor donde se dejaron.', 'warning'); return; }
    if (!this.almacenDestinoId) { this.mostrarToast('Selecciona a qué almacén regresan los cilindros.', 'warning'); return; }
    if (this.filasProveedor.length === 0) { this.mostrarToast('Agrega al menos un cilindro a la tabla.', 'warning'); return; }

    const sinCondicion = this.filasProveedor.find(f => f.estado === 'Vacío' && !f.condicion);
    if (sinCondicion) {
      this.mostrarToast(`El cilindro ${sinCondicion.serie} viene vacío: elige su condición.`, 'warning');
      return;
    }
    const sinFecha = this.filasProveedor.find(f => f.paraPH && !f.fechaPH);
    if (sinFecha) {
      this.mostrarToast(`Registra la fecha de la prueba hidrostática del cilindro ${sinFecha.serie}.`, 'warning');
      return;
    }

    const sinMarca = this.filasProveedor.find(f => f.estado === 'Vacío' && f.servicios.some(s => s.clave === 'valvula' && s.marcado && !s.marca));
    if (sinMarca) {
      this.mostrarToast(`En "Cambio de válvula" del cilindro ${sinMarca.serie} elige el tipo de marca: China o Americana.`, 'warning');
      return;
    }

    // Las firmas de quien recoge y del proveedor se piden SIEMPRE, ANTES de registrar el recojo
    // (haya o no órdenes de servicio). Si se cancela, no se registra nada. Una sola firma vale para todas las órdenes.
    const filasConOrden = this.filasProveedor.filter(f => f.estado === 'Vacío' && !f.paraPH && this.serviciosDeFila(f).length > 0);
    const serviciosFirma = filasConOrden.flatMap(f => this.serviciosDeFila(f).map(sv => ({
      nombre: `${f.serie} · ${sv.nombre}`,
      detalle: sv.detalle,
      costo: sv.costo
    })));
    const firmasProv = await this.pedirFirmasRecojo({
      cliente: prov.razon_social,
      sinOrden: filasConOrden.length === 0,
      serie: this.filasProveedor.map(f => f.serie).join(', '),
      servicios: serviciosFirma,
      total: serviciosFirma.reduce((tt, sv) => tt + sv.costo, 0)
    }, 'Proveedor', await this.nombreUsuarioActual());
    if (!firmasProv) {
      await this.mostrarAlerta('Falta la firma', 'Sin la firma de quien recoge y del proveedor no se puede registrar el recojo. No se guardó nada.');
      return;
    }
    const firmaUsuarioRecojo: string | null = firmasProv.usuario;
    const firmaProveedor: string | null = firmasProv.cliente;

    this.cargando = true;
    this.cdRef.detectChanges();

    const db = this.supabase.supabase;
    const fecha = new Date();
    const omitidos: string[] = [];
    let guardados = 0;
    const seriesGuardadas: string[] = [];
    let falloDatos = false;
    let ordenes = 0;
    let falloOrden = false;
    const ordenesCreadas: { id: number | null; serie: string; servicios: { nombre: string; detalle: string; costo: number }[]; total: number; cilindro: any }[] = [];

    try {
      const usuario = await this.nombreUsuarioActual();
      const userRes = await db.auth.getUser();
      const usuarioId = userRes?.data?.user?.id || null;
      const almProv = this.almacenProveedor.trim();

      for (const f of [...this.filasProveedor]) {
        const serie = normalizarSerie(f.serie);

        // Evita recojos duplicados si alguien más ya lo recogió
        const est = await obtenerEstado(db, serie);
        if (!haSalido(est)) { omitidos.push(f.serie); continue; }

        const condicion = f.paraPH ? 'Se recoge lleno y con su P.H' : f.condicion;
        const serviciosOrden = f.estado === 'Vacío' && !f.paraPH ? this.serviciosDeFila(f) : [];
        const textoServicios = serviciosOrden.map(sv => sv.nombre + (sv.detalle ? ` (${sv.detalle})` : '')).join(', ');
        const motivo = f.paraPH
          ? 'Prueba hidrostática - P.H · Se recoge lleno y con su P.H'
          : (condicion ? `${textoServicios || 'Llenado'} · ${condicion}` : 'Llenado');
        const observaciones = [
          'Recojo de proveedor',
          `Almacén del proveedor: ${almProv}`,
          f.codigo && `Código de producto: ${f.codigo}`,
          f.paraPH && `Fecha P.H: ${this.fmtFechaISO(f.fechaPH)}`
        ].filter(t => !!t).join(' | ');

        // 1) El recojo
        const { error } = await db.from('recojos').insert([{
          codigo_qr: serie,
          cliente: prov.razon_social,
          estado: f.estado,
          motivo,
          observaciones,
          almacen_destino_id: this.almacenDestinoId,
          fecha_recojo: fecha.toISOString()
        }]);
        if (error) throw error;

        // 2) Reingreso al almacén (con "Recojo de ..." para que el historial lo reconozca)
        const { error: errIng } = await db.from('ingreso_cilindros').insert([{
          propiedad: 'ELECTRAMETAL',
          cliente_id: null,
          estado: f.estado === 'Vacío' ? 'VACIO' : 'DEVOLUCION',
          almacen_id: this.almacenDestinoId,
          observacion: [`Recojo de ${prov.razon_social}`, `Estado: ${f.estado}`, `Motivo: ${motivo}`, `Almacén del proveedor: ${almProv}`].join(' | '),
          cilindros_ingresados: [{
            numero_serie: serie,
            tipo_gas: f.tipo_gas,
            registrado_por: usuario,
            capacidad: f.capacidad,
            metodo_identificacion: 'qr'
          }],
          usuario_id: usuarioId
        }]);
        if (errIng) console.error('El recojo se guardó, pero no se pudo anotar el reingreso:', errIng);

        // 3) Datos del cilindro que salen en su reporte: código, estado, condición y fecha de P.H
        const cambios: any = { estado_cilindro: f.estado, condicion_cilindro: condicion || null };
        if (f.codigo) cambios.codigo_producto = f.codigo;
        if (f.paraPH) cambios.fecha_ph = f.fechaPH;
        const { error: errCil } = await db.from('cilindros').update(cambios).ilike('numero_serie', this.escaparIlike(serie));
        if (errCil) { console.error('No se pudieron guardar los datos del cilindro:', errCil); falloDatos = true; }

        // 4) Cilindro recogido vacío: orden de servicio automática (queda PENDIENTE para planta / almacén)
        if (serviciosOrden.length > 0) {
          const totalOrden = serviciosOrden.reduce((t, sv) => t + sv.costo, 0);
          const { data: ordNueva, error: errOrd } = await db.from('ordenes_servicio').insert([{
            numero_serie: serie,
            cliente: prov.razon_social,
            sucursal: this.obtenerNombreAlmacenDestino() || '-',
            servicios: serviciosOrden,
            costo_total: totalOrden,
            estado: 'PENDIENTE',
            usuario_id: usuarioId
          }]).select('id').single();
          if (errOrd) { console.error('No se pudo guardar la orden de servicio:', errOrd); falloOrden = true; }
          else {
            ordenes++;
            ordenesCreadas.push({ id: ordNueva?.id ?? null, serie: f.serie, servicios: serviciosOrden, total: totalOrden, cilindro: f.datos });
          }
        }

        guardados++;
        seriesGuardadas.push(serie);
        this.filasProveedor = this.filasProveedor.filter(x => x !== f);
      }

      if (guardados > 0) {
        const base = falloDatos
          ? `${guardados} recojo(s) registrado(s), pero no se pudieron guardar el estado / código / fecha de P.H en el cilindro.`
          : `${guardados} cilindro(s) recogido(s) de ${prov.razon_social} y de vuelta en ${this.obtenerNombreAlmacenDestino()}.`;
        const ord = ordenes > 0 ? ` Se crearon ${ordenes} orden(es) de servicio pendiente(s).` : '';
        this.mostrarToast(base + ord + (falloOrden ? ' Alguna orden de servicio no se pudo guardar.' : ''), falloDatos || falloOrden ? 'warning' : 'success');
      }
      // Si todos llegaron llenos no hay ninguna orden de servicio: las firmas se guardan igual en `ordenes_servicio`
      // (una fila de DEVOLUCIÓN, sin servicios ni costo) para que el historial muestre el documento firmado
      if (seriesGuardadas.length > 0 && ordenesCreadas.length === 0 && (firmaProveedor || firmaUsuarioRecojo)) {
        const { data: ordFirma, error: errFirma } = await db.from('ordenes_servicio').insert([{
          numero_serie: seriesGuardadas[0],
          cliente: prov.razon_social,
          sucursal: this.obtenerNombreAlmacenDestino() || '-',
          servicios: [],
          costo_total: 0,
          estado: 'DEVOLUCION',
          usuario_id: usuarioId
        }]).select('id').single();
        if (errFirma) {
          console.warn('No se pudieron guardar las firmas del recojo:', errFirma);
        } else if (ordFirma?.id) {
          if (firmaProveedor) await this.guardarFirmaOrden(ordFirma.id, firmaProveedor);
          if (firmaUsuarioRecojo) await this.guardarFirmaUsuarioOrden(ordFirma.id, firmaUsuarioRecojo);
        }
      }

      // La firma ya se pidió antes de registrar: se guarda en cada orden de servicio creada
      if (firmaProveedor) {
        for (const o of ordenesCreadas) {
          if (o.id) await this.guardarFirmaOrden(o.id, firmaProveedor);
          if (o.id && firmaUsuarioRecojo) await this.guardarFirmaUsuarioOrden(o.id, firmaUsuarioRecojo);
        }
      }

      if (omitidos.length > 0) {
        await this.mostrarAlerta('Cilindros omitidos', `Ya no figuran como salidos y no se recogieron: ${omitidos.join(', ')}.`);
        this.filasProveedor = this.filasProveedor.filter(f => !omitidos.includes(f.serie));
      }

      // Igual que en el recojo de cliente: ver / imprimir la orden y enviarla por WhatsApp o correo
      if (ordenesCreadas.length > 0) {
        const sucursal = this.obtenerNombreAlmacenDestino() || '-';
        const telefono = this.normalizarTelefonoPeru(String(prov.telefono || ''));
        const email = String(prov.email || '').trim();
        await this.ofrecerOrdenesProveedor(ordenesCreadas.map(o => ({
          id: o.id,
          tipoDoc: 'DEVOLUCION',
          fecha,
          sucursal,
          cliente: prov.razon_social,
          serie: o.serie,
          servicios: o.servicios,
          total: o.total,
          estadoCilindro: 'Vacío',
          observaciones: '',
          cilindro: o.cilindro || {},
          telefono,
          email,
          usuario,
          firmaUsuario: firmaUsuarioRecojo,
          firma: firmaProveedor
        })));
      }

      if (this.filasProveedor.length === 0) {
        this.proveedorId = null;
        this.almacenProveedor = '';
        this.almacenDestinoId = null;
      }
    } catch (error: any) {
      console.error('Error al guardar el recojo de proveedor:', error);
      this.mostrarToast('Error al guardar: ' + (error?.message || 'Intente de nuevo'), 'danger');
    } finally {
      this.cargando = false;
      this.cdRef.detectChanges();
    }
  }

  async cargarAlmacenes() {
    try {
      const { data, error } = await this.supabase.supabase
        .from('almacenes')
        .select('id, nombre')
        .order('nombre', { ascending: true });

      if (error) {
        console.error('Error al obtener almacenes:', error);
        return;
      }

      this.listaAlmacenes = data || [];
    } catch (err) {
      console.error('Error inesperado al cargar almacenes:', err);
    }
  }

  /**
   * Devuelve la clase de color según el tipo de gas, sin depender de que el
   * texto venga EXACTAMENTE igual (tildes, mayúsculas o espacios de más
   * suelen romper una comparación === directa contra el valor de la BD).
   * Misma paleta que Salida: oxígeno verde, acetileno rojo, etc.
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

  obtenerNombreAlmacenDestino(): string {
    if (!this.almacenDestinoId) return '';
    const alm = this.listaAlmacenes.find((a: any) => a.id === this.almacenDestinoId);
    return alm ? alm.nombre : '';
  }

  /** Almacén desde el que salió el cilindro (antes de llegar al cliente / destino). */
  obtenerNombreAlmacenOrigen(cil?: any): string {
    const idOrigen = cil?._est?.almacenId;
    if (!idOrigen) return '';
    const alm = this.listaAlmacenes.find((a: any) => a.id === idOrigen);
    return alm ? alm.nombre : '';
  }

  /** Arma la ficha que se muestra: datos del inventario + su último movimiento. */
  private armarFicha(inventario: any, est: EstadoCilindro): any {
    const inv = inventario || {};
    return {
      ...inv,
      numero_serie: inv.numero_serie || est.serie,
      fecha_ultima_salida: est.fecha,
      estado_fisico: est.estadoRegistro,
      _est: est
    };
  }

  // --- Historial de recojos con calendario ---

  private fechaLocalISO(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  async abrirModalHistorial() {
    const hoy = this.fechaLocalISO(new Date());
    this.fechaMaxHistorial = hoy;
    this.fechaHistorial = hoy;
    this.terminoHistorial = '';
    this.modalHistorialAbierto = true;
    await this.cargarRecojosDelDia();
  }

  cerrarModalHistorial() {
    this.modalHistorialAbierto = false;
  }

  alCambiarFechaHistorial(event: any) {
    const valor = String(event?.detail?.value || '').slice(0, 10);
    if (!valor || valor === this.fechaHistorial) return;
    this.fechaHistorial = valor;
    this.cargarRecojosDelDia();
  }

  /** Se llama al escribir en el buscador del historial (serie o cliente, de cualquier fecha). */
  alBuscarHistorial(event: any) {
    this.terminoHistorial = (event?.detail?.value || '').toString().trim();
    this.cargarRecojosDelDia();
  }

  /**
   * Trae los recojos para la tabla del historial: los del día elegido en el calendario
   * (de 00:00 a 24:00, hora local) o, si hay algo escrito en el buscador, los de cualquier
   * fecha que coincidan con la serie o el cliente. La búsqueda NO distingue mayúsculas de minúsculas.
   */
  async cargarRecojosDelDia(silencioso: boolean = false) {
    const seq = ++this.cargaHistorialSeq;
    // En modo silencioso no se muestra el spinner: así la tabla no se destruye y el scroll se conserva
    if (!silencioso) {
      this.cargandoHistorial = true;
      this.cdRef.detectChanges();
    }

    try {
      let consulta = this.supabase.supabase.from('recojos').select('*');

      if (this.terminoHistorial) {
        // Se quitan los caracteres que rompen el filtro y se escapan los comodines
        const limpio = this.terminoHistorial.replace(/[,()"]/g, ' ').trim();
        const patron = `%${this.escaparIlike(limpio)}%`;
        consulta = consulta.or(`codigo_qr.ilike.${patron},cliente.ilike.${patron}`);
      } else {
        const [a, m, d] = this.fechaHistorial.split('-').map(Number);
        const inicio = new Date(a, m - 1, d, 0, 0, 0, 0);
        const fin = new Date(a, m - 1, d + 1, 0, 0, 0, 0);
        consulta = consulta
          .gte('fecha_recojo', inicio.toISOString())
          .lt('fecha_recojo', fin.toISOString());
      }

      // Cada modo ve solo su propio historial. Un recojo es "de proveedor" si sus observaciones
      // empiezan con "Recojo de proveedor" O si el nombre que lleva es el de un proveedor
      // registrado (así también se separan los recojos antiguos o los que se hicieron desde el
      // modo cliente con el nombre de un proveedor). Todo lo demás es de clientes.
      const nombresProv: string[] = Array.from(new Set(
        (this.listaProveedores || [])
          .map((p: any) => String(p?.razon_social || '').trim())
          .filter((n: string) => !!n)
      ));
      const entreComillas = (v: string) => `"${this.escaparIlike(v).replace(/[\\"]/g, '\\$&')}"`;

      if (this.modoRecojo === 'proveedor') {
        const conds = ['observaciones.ilike."Recojo de proveedor%"']
          .concat(nombresProv.map(n => `cliente.ilike.${entreComillas(n)}`));
        consulta = consulta.or(conds.join(','));
      } else {
        consulta = consulta.or('observaciones.is.null,observaciones.not.ilike."Recojo de proveedor%"');
        for (const n of nombresProv) {
          consulta = consulta.not('cliente', 'ilike', this.escaparIlike(n));
        }
      }

      const { data, error } = await consulta
        .order('fecha_recojo', { ascending: false })
        .limit(300);

      if (error) throw error;

      const filas = data || [];
      const inventario = await this.buscarInventarioPorSeries(
        filas.map((r: any) => normalizarSerie(r.codigo_qr))
      );

      // Si mientras tanto se pidió otra consulta, esta respuesta ya no sirve
      if (seq !== this.cargaHistorialSeq) return;

      const filasHistorial = filas.map((r: any) => {
        const inv = inventario.get(normalizarSerie(r.codigo_qr));
        const alm = this.listaAlmacenes.find((x: any) => x.id === r.almacen_destino_id);
        const f = new Date(r.fecha_recojo);
        return {
          ...r,
          _fecha: f.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric' }),
          _hora: this.fmtHora(f),
          _almacen: alm ? alm.nombre : '',
          _tipoGas: inv?.tipo_gas || '',
          _capacidad: inv ? this.capacidadTexto(inv) : ''
        };
      });

      // Los cilindros recogidos juntos (misma fecha y hora, mismo cliente y mismo almacén) forman UN solo recojo:
      // quedan seguidos y la primera fila lleva fecha, hora, cliente y almacén para todo el grupo.
      const grupos = new Map<string, any[]>();
      filasHistorial.forEach((r: any) => {
        const clave = `${r.fecha_recojo}|${String(r.cliente || '').trim().toUpperCase()}|${r.almacen_destino_id}`;
        grupos.set(clave, [...(grupos.get(clave) || []), r]);
      });
      const agrupadas: any[] = [];
      grupos.forEach((g, clave) => {
        const sinOrdenGrupo = g.every((r: any) => this.sinDocumento(r));
        g.forEach((r: any, i: number) => {
          r._grupoN = g.length;
          r._primero = i === 0;
          r._claveGrupo = clave;
          r._sinOrdenGrupo = sinOrdenGrupo;
          agrupadas.push(r);
        });
      });
      this.recojosDelDia = agrupadas;
      this.gruposDelDia = agrupadas.filter((r: any) => r._primero).map((r: any) => ({
        clave: r._claveGrupo,
        fecha: r._fecha,
        hora: r._hora,
        cliente: r.cliente || '-',
        almacen: r._almacen || '-',
        cantidad: r._grupoN,
        sinOrden: r._sinOrdenGrupo,
        primero: r,
        miembros: agrupadas.filter((x: any) => x._claveGrupo === r._claveGrupo)
      }));
    } catch (err) {
      if (seq !== this.cargaHistorialSeq) return;
      console.error('Error al cargar el historial de recojos:', err);
      this.recojosDelDia = [];
      this.gruposDelDia = [];
      this.mostrarToast('No se pudo cargar el historial de recojos.', 'danger');
    } finally {
      if (seq === this.cargaHistorialSeq) {
        this.cargandoHistorial = false;
        this.cdRef.detectChanges();
      }
    }
  }

  /** Cantidad de recojos del historial: los cilindros recogidos juntos cuentan como uno. */
  get cantidadRecojos(): number {
    return this.recojosDelDia.filter(r => r._primero).length;
  }

  /** Estados que indican un problema del cilindro (se resaltan en la tabla). */
  estadoConAnomalia(estado: string | null | undefined): boolean {
    return /fuga|da[ñn]ado|mantenimiento/i.test(estado || '');
  }

  /**
   * Elimina un recojo hecho por error (por ejemplo, de una serie equivocada). Además del recojo se
   * quita el reingreso que dejó en el Historial de Ingresos y su orden de servicio, para que el
   * cilindro vuelva a figurar como salido.
   */
  /** Abre el detalle de un recojo: todos sus cilindros con gas, capacidad, estado, motivo y observaciones. */
  abrirDetalleRecojo(g: any) {
    this.detalleGrupo = g;
    this.modalDetalleAbierto = true;
  }

  cerrarDetalleRecojo() {
    this.modalDetalleAbierto = false;
    this.detalleGrupo = null;
  }

  /** Elimina el recojo completo (todos los cilindros que se recogieron juntos). */
  async eliminarGrupoRecojo(g: any, event?: Event) {
    event?.stopPropagation();
    if (!g?.miembros?.length || g._eliminando) return;

    const el = event?.target as HTMLElement | null;
    const contenido: any = el?.closest('ion-content');
    const arriba = (await contenido?.getScrollElement?.())?.scrollTop ?? 0;
    const restaurar = () => setTimeout(() => contenido?.scrollToPoint?.(0, arriba, 0), 0);

    const n = g.miembros.length;
    const alert = await this.alertController.create({
      header: 'Eliminar recojo',
      message: n === 1
        ? `¿Eliminar el recojo del cilindro ${g.miembros[0].codigo_qr} (${g.fecha} ${g.hora})? ` +
          `También se quitará su reingreso al almacén y su orden de servicio, y el cilindro volverá a figurar como salido.`
        : `¿Eliminar el recojo de ${n} cilindros de ${g.cliente} (${g.fecha} ${g.hora})? ` +
          `También se quitarán sus reingresos al almacén y sus órdenes de servicio, y los cilindros volverán a figurar como salidos.`,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Eliminar', role: 'destructive' }
      ]
    });
    await alert.present();
    const { role } = await alert.onDidDismiss();
    if (role !== 'destructive') { restaurar(); return; }

    g._eliminando = true;
    this.cdRef.detectChanges();
    let eliminados = 0;
    for (const m of g.miembros) {
      if (!(await this.ejecutarEliminarRecojo(m, false))) break;
      eliminados++;
    }
    g._eliminando = false;
    if (eliminados === n) {
      this.mostrarToast(n === 1 ? 'Recojo eliminado.' : `Recojo eliminado (${n} cilindros).`, 'success');
    }
    if (this.modalDetalleAbierto) this.cerrarDetalleRecojo();
    await this.cargarRecojosDelDia(true);
    restaurar();
  }

  async eliminarRecojo(r: any, event?: Event) {
    event?.stopPropagation();
    if (!r?.id || r._eliminando) return;

    // Guardar dónde estaba la pantalla (scroll horizontal de la tabla y vertical del modal)
    const el = event?.target as HTMLElement | null;
    const contenido: any = el?.closest('ion-content');
    const tabla = el?.closest('.tabla-scroll') as HTMLElement | null;
    const izquierda = tabla?.scrollLeft ?? 0;
    const arriba = (await contenido?.getScrollElement?.())?.scrollTop ?? 0;

    const restaurar = () => setTimeout(() => {
      if (tabla) tabla.scrollLeft = izquierda;
      contenido?.scrollToPoint?.(0, arriba, 0);
    }, 0);

    const alert = await this.alertController.create({
      header: 'Eliminar recojo',
      message: `¿Eliminar el recojo del cilindro ${r.codigo_qr} (${r._fecha} ${r._hora})? ` +
        `También se quitará su reingreso al almacén y su orden de servicio, y el cilindro volverá a figurar como salido.`,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Eliminar', role: 'destructive' }
      ]
    });
    await alert.present();

    const { role } = await alert.onDidDismiss();
    if (role === 'destructive') {
      await this.ejecutarEliminarRecojo(r);
    }
    restaurar();   // al cancelar, al cerrar tocando fuera o al terminar de eliminar
  }

  /** Para que Angular no recree las filas de la tabla al recargar el historial. */
  porId(_: number, r: any) { return r.id; }

  private async ejecutarEliminarRecojo(r: any, individual = true): Promise<boolean> {
    r._eliminando = true;
    this.cdRef.detectChanges();

    try {
      const db = this.supabase.supabase;
      const serie = normalizarSerie(r.codigo_qr);
      const fechaRecojo = new Date(r.fecha_recojo).getTime();
      const distancia = (valor: any) => Math.abs(new Date(valor).getTime() - fechaRecojo);
      const UNA_HORA = 3600000;

      // 1) Reingreso que dejó el recojo en el Historial de Ingresos. Si no se quita, el cilindro
      //    seguiría figurando dentro de planta aunque el recojo ya no exista.
      const { data: ingresos, error: errIngresos } = await db
        .from('ingreso_cilindros')
        .select('*')
        .contains('cilindros_ingresados', JSON.stringify([{ numero_serie: serie }]))
        .like('observacion', 'Recojo de%');
      if (errIngresos) throw errIngresos;

      const lista: any[] = ingresos || [];
      let reingreso: any = null;
      if (lista.some(i => i.created_at)) {
        const cercanos = lista.filter(i => i.created_at && distancia(i.created_at) <= UNA_HORA);
        if (cercanos.length > 0) {
          reingreso = cercanos.reduce((a, b) => (distancia(b.created_at) < distancia(a.created_at) ? b : a));
        }
      } else if (lista.length > 0) {
        reingreso = lista.reduce((a, b) => (b.id > a.id ? b : a));
      }

      if (reingreso) {
        const { data: quitados, error } = await db
          .from('ingreso_cilindros').delete().eq('id', reingreso.id).select('id');
        if (error) throw error;
        if (!quitados || quitados.length === 0) {
          throw new Error('No se pudo quitar el reingreso del Historial de Ingresos (sin permiso).');
        }
      }

      // 2) Orden de servicio que se generó con ese recojo (si falla no se detiene el proceso)
      const { data: ordenes, error: errOrdenes } = await db
        .from('ordenes_servicio')
        .select('id, created_at')
        .ilike('numero_serie', this.escaparIlike(serie));
      if (!errOrdenes) {
        const cercanas = (ordenes || []).filter((o: any) => distancia(o.created_at) <= UNA_HORA);
        if (cercanas.length > 0) {
          const orden = cercanas.reduce((a: any, b: any) => (distancia(b.created_at) < distancia(a.created_at) ? b : a));
          const { error } = await db.from('ordenes_servicio').delete().eq('id', orden.id);
          if (error) console.warn('No se pudo eliminar la orden de servicio del recojo:', error);
        }
      }

      // 3) El recojo en sí
      const { data: eliminado, error: errRecojo } = await db
        .from('recojos').delete().eq('id', r.id).select('id');
      if (errRecojo) throw errRecojo;
      if (!eliminado || eliminado.length === 0) {
        throw new Error('No se pudo eliminar el recojo (sin permiso).');
      }

      // 4) Si para este recojo se había cancelado el saldo de la salida, la deuda vuelve como estaba
      const deudaRestaurada = await this.restaurarDeudaDeSalida(serie, fechaRecojo);

      if (individual) this.mostrarToast(
        `Recojo eliminado. El cilindro ${r.codigo_qr} vuelve a figurar como salido` +
        (deudaRestaurada ? ' y su deuda volvió como estaba.' : '.'),
        'success'
      );
      if (individual) await this.cargarRecojosDelDia(true);
      return true;
    } catch (err: any) {
      console.error('Error al eliminar el recojo:', err);
      this.mostrarToast('No se pudo eliminar el recojo: ' + (err?.message || ''), 'danger');
      return false;
    } finally {
      r._eliminando = false;
      this.cdRef.detectChanges();
    }
  }

  /**
   * Deshace la cancelación del saldo (ver ejecutarCancelarSaldo) de la salida de la que salió el cilindro:
   * devuelve lo que había dejado a cuenta y lo que restaba por pagar, y quita la línea de la nota.
   * Devuelve true si había una cancelación que deshacer. Si falla, avisa pero no detiene la eliminación.
   */
  private async restaurarDeudaDeSalida(serie: string, fechaRecojo: number): Promise<boolean> {
    try {
      const db = this.supabase.supabase;
      const hallado = await this.buscarSalidaConPago(serie, fechaRecojo);
      if (!hallado) return false;
      const { sal, lineas, idx } = hallado;

      const montos = lineas[idx].match(/Saldo\D*([\d.]+) cancelado el .*antes dejó a cuenta\D*([\d.]+)/);
      if (!montos) return false;
      const restanteAntes = parseFloat(montos[1]);
      const aCuentaAntes = parseFloat(montos[2]);
      if (!isFinite(restanteAntes) || !isFinite(aCuentaAntes)) return false;

      lineas.splice(idx, 1);
      const { error: errUpd } = await db
        .from('salida_cilindros')
        .update({
          garantia_monto: aCuentaAntes,
          garantia_restante: restanteAntes,
          garantia_nota: lineas.filter(x => !!x).join(' · ') || null
        })
        .eq('id', sal.id);
      if (errUpd) throw errUpd;
      return true;
    } catch (err: any) {
      console.error('No se pudo devolver la deuda de la salida:', err);
      this.mostrarToast('El recojo se eliminó, pero no se pudo devolver la deuda de la salida: ' + (err?.message || ''), 'warning');
      return false;
    }
  }

  /**
   * Busca la salida de la que salió el cilindro (la más reciente antes del recojo) que tenga un saldo
   * cancelado, y la posición de esa línea dentro de su nota ("Saldo S/ X cancelado el ... (antes dejó a cuenta S/ Y) (medio)").
   */
  private async buscarSalidaConPago(serie: string, fechaRecojo: number): Promise<{ sal: any; lineas: string[]; idx: number } | null> {
    const { data, error } = await this.supabase.supabase
      .from('salida_cilindros')
      .select('*')
      .like('garantia_nota', '%cancelado el%');
    if (error) throw error;

    const tiempo = (sal: any): number => {
      const v = sal.created_at || sal.fecha_salida || sal.fecha_registro || sal.fecha;
      return v ? new Date(v).getTime() : NaN;
    };

    const candidatas = (data || []).filter((sal: any) => {
      const t = tiempo(sal);
      return Array.isArray(sal.cilindros_egresados) &&
        sal.cilindros_egresados.some((x: any) =>
          normalizarSerie(x?.numero_serie || x?.numeroSerie || x?.serie || '') === serie) &&
        (!isFinite(t) || t <= fechaRecojo);
    });
    if (candidatas.length === 0) return null;
    const sal = candidatas.reduce((a: any, b: any) => (tiempo(b) > tiempo(a) ? b : a));

    const lineas: string[] = String(sal.garantia_nota || '').split(' · ');
    let idx = -1;
    for (let i = lineas.length - 1; i >= 0; i--) {
      if (/^Saldo .+ cancelado el /.test(lineas[i])) { idx = i; break; }
    }
    return idx < 0 ? null : { sal, lineas, idx };
  }

  /** Datos del pago del saldo para la orden de servicio (medio, monto y fecha). Si no hubo, devuelve null. */
  private async buscarPagoSaldo(serie: string, fechaRecojo: number): Promise<any | null> {
    try {
      const hallado = await this.buscarSalidaConPago(serie, fechaRecojo);
      if (!hallado) return null;
      const m = hallado.lineas[hallado.idx].match(/^Saldo (.+?) cancelado el (.+?) \(antes dejó a cuenta (.+?)\)(?: \((.+)\))?$/);
      if (!m) return null;

      const num = (t: string) => parseFloat((String(t).match(/[\d.]+/) || ['NaN'])[0]);
      const prefijo = (t: string) => String(t).replace(/[\d.\s]+$/, '').trim();
      const sumaTotal = num(m[1]) + num(m[3]);

      return {
        medio: (m[4] || 'No indicado').trim(),
        saldoPagado: m[1],
        fecha: m[2],
        total: isFinite(sumaTotal) ? `${prefijo(m[1])} ${sumaTotal.toFixed(2)}`.trim() : ''
      };
    } catch (err) {
      console.error('No se pudo leer el pago del saldo:', err);
      return null;
    }
  }

  /** Título sobre la tabla: la fecha elegida o el texto buscado. */
  get tituloHistorial(): string {
    return this.terminoHistorial ? `Resultados para "${this.terminoHistorial}"` : this.fechaHistorialTexto;
  }

  /** Texto "miércoles, 11 de noviembre de 2026" del día elegido. */
  get fechaHistorialTexto(): string {
    if (!this.fechaHistorial) return '';
    const [a, m, d] = this.fechaHistorial.split('-').map(Number);
    return this.fmtFecha(new Date(a, m - 1, d));
  }

  // --- Picker de cilindros en salida (con clientes) ---

  async abrirModalListaCilindros() {
    this.modalListaAbierto = true;
    this.terminoBusquedaLista = '';
    this.fechaFiltroLista = '';
    await this.cargarCilindrosEnSalida();
  }

  cerrarModalListaCilindros() {
    this.modalListaAbierto = false;
  }

  /**
   * Marca los cilindros que salieron JUNTOS (misma salida) cuando son 2 o más: les pone el tamaño del
   * grupo (_grupoN) y un color (_grupoColor) para resaltarlos, y los deja uno al lado del otro.
   */
  private agruparPorSalida(lista: any[]): any[] {
    const claveDe = (c: any): string => {
      const id = c?._prestamo?.salidaId;
      if (id != null && id !== '') return 'c' + id;
      const idProv = this.salidaProvPorSerie.get(normalizarSerie(c?.numero_serie));
      return idProv != null ? 'p' + idProv : '';
    };

    const grupos = new Map<string, any[]>();
    lista.forEach((c: any) => {
      const k = claveDe(c);
      if (k) grupos.set(k, [...(grupos.get(k) || []), c]);
    });

    const ordenado: any[] = [];
    const yaPuestos = new Set<string>();
    let colorSiguiente = 0;
    lista.forEach((c: any) => {
      const k = claveDe(c);
      const miembros = k ? grupos.get(k)! : [c];
      if (k && yaPuestos.has(k)) return;
      if (k) yaPuestos.add(k);
      if (miembros.length > 1) {
        const color = colorSiguiente++ % 6;
        miembros.forEach((m: any) => { m._grupoN = miembros.length; m._grupoColor = color; m._grupoKey = k; });
      } else {
        c._grupoN = 1;
        c._grupoColor = null;
        c._grupoKey = null;
      }
      ordenado.push(...miembros);
    });
    return ordenado;
  }

  /** serie -> id del proveedor al que se envió, según la salida más reciente sin cliente. */
  private async mapaProveedorPorSerie(): Promise<Map<string, any>> {
    const mapa = new Map<string, any>();
    this.salidaProvPorSerie = new Map<string, any>();
    try {
      const { data, error } = await this.supabase.supabase
        .from('salida_cilindros')
        .select('id, created_at, cilindros_egresados')
        .is('cliente_id', null)
        .order('created_at', { ascending: false })
        .limit(1000);
      if (error) throw error;
      (data || []).forEach((sal: any) => {
        (Array.isArray(sal.cilindros_egresados) ? sal.cilindros_egresados : []).forEach((x: any) => {
          const serie = normalizarSerie(x?.numero_serie || x?.numeroSerie || x?.serie || '');
          if (serie && x?.destino_proveedor_id != null && !mapa.has(serie)) {
            mapa.set(serie, x.destino_proveedor_id);
            this.salidaProvPorSerie.set(serie, sal.id);
          }
        });
      });
    } catch (err) {
      console.warn('No se pudo saber qué cilindros están en proveedores:', err);
    }
    return mapa;
  }

  /**
   * Trae TODOS los cilindros que salieron y aún no se recogen: aquellos cuyo
   * último movimiento en los historiales es una salida (a un cliente, a otro
   * almacén o a un lugar indicado en observación).
   */
  async cargarCilindrosEnSalida() {
    this.cargandoLista = true;
    this.cdRef.detectChanges();

    try {
      const estados = await cargarEstados(this.supabase.supabase);
      const fuera: EstadoCilindro[] = Array.from(estados.values())
        .filter(e => haSalido(e))
        .sort((a, b) => b.ms - a.ms);

      // Datos del inventario (gas, marca, capacidad) en UNA consulta
      const inventario = await this.buscarInventarioPorSeries(fuera.map(e => e.serie));

      const fichas = fuera.map(e => this.armarFicha(inventario.get(e.serie), e));
      await this.adjuntarNombresClientes(fichas);
      await this.adjuntarDatosPrestamo(fichas);

      // Quién tiene cada cilindro: si salió a un cliente va en la lista de clientes; si salió a un
      // proveedor (a que lo llenen) va en la lista de proveedores. Se toma la salida MÁS RECIENTE.
      const proveedorDeSerie = await this.mapaProveedorPorSerie();
      fichas.forEach((c: any) => {
        const msSalida = Number(c._est?.ms);
        if (msSalida) {
          const f = new Date(msSalida);
          c._fechaSalidaISO = this.fechaLocalISO(f);
          c._fechaSalida = f.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric' });
        }
        const provId = c._est?.clienteId ? null : proveedorDeSerie.get(normalizarSerie(c.numero_serie));
        c._proveedorId = provId ?? null;
        if (provId != null) {
          const prov = this.listaProveedores.find((p: any) => String(p.id) === String(provId));
          c._clienteNombre = prov?.razon_social || 'Proveedor';
        }
      });

      const visibles = fichas.filter((c: any) =>
        this.modoRecojo === 'proveedor' ? c._proveedorId != null : c._proveedorId == null
      );
      this.cilindrosEnSalida = this.agruparPorSalida(visibles);
    } catch (err) {
      console.error('Error al cargar los cilindros que salieron:', err);
      this.cilindrosEnSalida = [];
      this.mostrarToast('No se pudo cargar la lista de cilindros que salieron.', 'danger');
    } finally {
      this.filtrarListaCilindros();
      this.cargandoLista = false;
      this.cdRef.detectChanges();
    }
  }

  /** Escapa % _ \\ para usar la serie dentro de un ilike (igual que en Registro de cilindros). */
  private escaparIlike(valor: string): string {
    return valor.replace(/[\\%_]/g, '\\$&');
  }

  /**
   * Busca en `cilindros` los datos (gas, marca, capacidad) de varias series SIN distinguir
   * mayúsculas/minúsculas, igual que Registro de cilindros. Así "PRUEBA" encuentra "Prueba".
   * Devuelve un mapa con la serie normalizada como clave.
   */
  private async buscarInventarioPorSeries(series: string[]): Promise<Map<string, any>> {
    const inventario = new Map<string, any>();
    const unicas = Array.from(new Set(series.filter(x => !!x)));
    const TAMANO_LOTE = 50;

    for (let i = 0; i < unicas.length; i += TAMANO_LOTE) {
      const lote = unicas.slice(i, i + TAMANO_LOTE);
      const filtro = lote
        .map(serie => {
          const valor = this.escaparIlike(serie).replace(/[\\"]/g, '\\$&');
          return `numero_serie.ilike."${valor}"`;
        })
        .join(',');

      const { data, error } = await this.supabase.supabase
        .from('cilindros')
        .select('*')
        .or(filtro);

      if (error) {
        console.warn('No se pudieron leer los datos del inventario:', error);
        continue;
      }
      (data || []).forEach((c: any) => inventario.set(normalizarSerie(c.numero_serie), c));
    }
    return inventario;
  }

  /** Texto de a dónde fue el cilindro cuando no hay un cliente con nombre. */
  private textoDestinoSinCliente(est: EstadoCilindro): string {
    const almacenDestino = est.almacenDestinoId
      ? `Almacén: ${this.listaAlmacenes.find((a: any) => a.id === est.almacenDestinoId)?.nombre || est.almacenDestinoId}`
      : '';
    return est.destino || almacenDestino || est.observacion || '';
  }

  /**
   * Trae en UNA sola consulta los nombres de los clientes que aparecen en la
   * lista y los agrega a cada fila como `_clienteNombre`. Si la salida no fue
   * a un cliente, se usa el destino guardado (almacén u observación).
   */
  private async adjuntarNombresClientes(cilindros: any[]) {
    const ids = Array.from(
      new Set(cilindros.map((c: any) => c._est?.clienteId).filter((id: any) => !!id))
    );

    const mapa: { [id: number]: string } = {};
    const contactos: { [id: number]: any } = {};
    if (ids.length > 0) {
      try {
        const { data, error } = await this.supabase.supabase
          .from('clientes')
          .select('*')
          .in('id', ids);

        if (error || !data) {
          console.warn('No se pudieron resolver los nombres de clientes de la lista:', error);
        } else {
          data.forEach((c: any) => {
            mapa[c.id] = c.nombre_razon_social;
            contactos[c.id] = c;
          });
        }
      } catch (err) {
        console.warn('Error inesperado al resolver nombres de clientes:', err);
      }
    }

    cilindros.forEach((c: any) => {
      const est: EstadoCilindro = c._est;
      c._clienteNombre = (est.clienteId && mapa[est.clienteId]) || this.textoDestinoSinCliente(est);

      // Datos de contacto para el botón "Recordar"
      const cli = est.clienteId ? contactos[est.clienteId] : null;
      c._clienteTelefono = String(cli?.telefono || cli?.celular || cli?.whatsapp || '').trim();
      c._clienteEmail = String(cli?.email || cli?.correo || '').trim();
      c._medioAlerta = cli?.medio_alerta || '';
    });
  }

  /**
   * Busca, para cada cilindro de la lista, la salida de la que salió y agrega `_prestamo` con
   * la fecha en que termina el préstamo y el detalle de pago (total, a cuenta, restante).
   * Si falla o la salida no tiene préstamo/garantía, el recordatorio sale sin esos datos.
   */
  private async adjuntarDatosPrestamo(cilindros: any[]) {
    const ids = Array.from(
      new Set(cilindros.map((c: any) => c._est?.clienteId).filter((id: any) => !!id))
    );
    if (ids.length === 0) return;

    try {
      const { data, error } = await this.supabase.supabase
        .from('salida_cilindros')
        .select('*')
        .in('cliente_id', ids);

      if (error || !data) {
        console.warn('No se pudieron leer los datos del préstamo:', error);
        return;
      }

      const tiempo = (sal: any): number => {
        const v = sal.created_at || sal.fecha_salida || sal.fecha_registro || sal.fecha;
        return v ? new Date(v).getTime() : NaN;
      };

      cilindros.forEach((c: any) => {
        const est: EstadoCilindro = c._est;
        if (!est?.clienteId) return;

        const serie = normalizarSerie(c.numero_serie);
        const candidatas = data.filter((sal: any) =>
          sal.cliente_id === est.clienteId &&
          Array.isArray(sal.cilindros_egresados) &&
          sal.cilindros_egresados.some((x: any) =>
            normalizarSerie(x?.numero_serie || x?.numeroSerie || x?.serie || '') === serie)
        );
        if (candidatas.length === 0) return;

        // Si el cilindro salió varias veces al mismo cliente, se toma la salida más cercana a su último movimiento
        const distancia = (sal: any) => {
          const t = tiempo(sal);
          return isFinite(t) ? Math.abs(t - est.ms) : Infinity;
        };
        const sal = candidatas.reduce((a: any, b: any) => (distancia(b) < distancia(a) ? b : a));

        let vence: Date | null = null;
        if (sal.vencimiento_at) vence = new Date(sal.vencimiento_at);
        else if (sal.fecha_vencimiento) vence = new Date(`${sal.fecha_vencimiento}T00:00:00`);

        c._prestamo = {
          salidaId: sal.id,
          vence: vence && !isNaN(vence.getTime()) ? vence : null,
          moneda: sal.garantia_moneda || 'PEN',
          total: sal.garantia_total ?? null,
          aCuenta: sal.garantia_monto ?? null,
          restante: sal.garantia_restante ?? null
        };
      });
    } catch (err) {
      console.warn('Error inesperado al leer los datos del préstamo:', err);
    }
  }

  formatoFechaHora(d: Date): string {
    return d.toLocaleString('es-PE', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: true
    });
  }

  /**
   * Capacidad del cilindro = su CONTENIDO con su unidad (igual que en Ingreso y Registro de cilindros):
   * acetileno -> kg; los demás gases -> la unidad registrada (m³ / kg). Los litros NO son la capacidad.
   */
  capacidadTexto(cil: any): string {
    if (!cil?.contenido) return '';
    const esAcetileno = String(cil.tipo_gas || '').toUpperCase().includes('ACETILENO');
    const unidad = esAcetileno ? 'kg' : (cil.unidad_medida || '');
    return `${cil.contenido} ${unidad}`.trim();
  }

  prestamoVencido(p: any): boolean {
    return !!p?.vence && p.vence.getTime() < Date.now();
  }

  formatoMontoPrestamo(moneda: string, n: any): string {
    const simbolo = moneda === 'USD' ? 'US$' : 'S/';
    return `${simbolo} ${Number(n).toFixed(2)}`;
  }

  /** Lo que aún resta por pagar de la salida (0 si no hay garantía o ya está cancelado). */
  saldoPendiente(p: any): number {
    if (!p || p.total === null || p.aCuenta === null) return 0;
    const r = p.restante !== null && p.restante !== undefined ? Number(p.restante) : Number(p.total) - Number(p.aCuenta);
    return isFinite(r) && r > 0 ? Math.round(r * 100) / 100 : 0;
  }

  // --- Ventana (al centro) para elegir cómo pagó el cliente el saldo ---
  modalPagoAbierto: boolean = false;
  pagoPendiente: any = null;
  pagoSaldo: number = 0;
  pagoMontoAnimado: number = 0;

  // --- Comprobante que sale al cancelar el saldo ---
  modalComprobanteAbierto: boolean = false;
  comprobantePago: any = null;
  confeti = Array.from({ length: 22 }, (_, i) => ({
    izq: (i * 4.7 + 3) % 100,
    retraso: (i % 7) * 0.08,
    duracion: 1.1 + (i % 5) * 0.18,
    color: ['#16a34a', '#2563eb', '#7c3aed', '#f59e0b', '#ec4899', '#14b8a6'][i % 6]
  }));

  /** Abre la ventana para elegir cómo pagó el cliente (Efectivo, Transferencia, Yape o Plin). */
  cancelarSaldo(p: any) {
    const saldo = this.saldoPendiente(p);
    if (!saldo || !p?.salidaId || this.cancelandoSaldo) return;
    this.pagoPendiente = p;
    this.pagoSaldo = saldo;
    this.pagoMontoAnimado = 0;
    this.modalPagoAbierto = true;
    this.animarMontoPago(saldo);
  }

  /** El monto sube desde 0 hasta el saldo en medio segundo. */
  private animarMontoPago(destino: number) {
    const inicio = performance.now();
    const duracion = 650;
    const paso = (t: number) => {
      const k = Math.min(1, (t - inicio) / duracion);
      this.pagoMontoAnimado = destino * (1 - Math.pow(1 - k, 3));
      this.cdRef.detectChanges();
      if (k < 1 && this.modalPagoAbierto) {
        requestAnimationFrame(paso);
      } else {
        this.pagoMontoAnimado = destino;
        this.cdRef.detectChanges();
      }
    };
    requestAnimationFrame(paso);
  }

  /** Se eligió el medio de pago: se cierra la ventana y se registra el pago. */
  elegirMedioPago(medio: string) {
    const p = this.pagoPendiente;
    const saldo = this.pagoSaldo;
    this.modalPagoAbierto = false;
    if (!p) return;
    this.ejecutarCancelarSaldo(p, saldo, medio);
  }

  cerrarModalPago() {
    this.modalPagoAbierto = false;
  }

  cerrarComprobantePago() {
    this.modalComprobanteAbierto = false;
    this.comprobantePago = null;
  }

  descargarComprobantePago() {
    const comp = this.comprobantePago;
    if (!comp) return;
    this.archivos.exportarPdf(this.construirPdfComprobantePago(comp), `comprobante_pago_${comp.numero}.pdf`);
  }

  /** Celular: menú de Android (ver, compartir, imprimir). Computadora: se abre en otra pestaña. */
  abrirComprobantePago() {
    const comp = this.comprobantePago;
    if (!comp) return;
    const doc = this.construirPdfComprobantePago(comp);
    if (this.archivos.esCelular) {
      this.archivos.imprimirPdf(doc, `comprobante_pago_${comp.numero}.pdf`);
      return;
    }
    const url = URL.createObjectURL(doc.output('blob'));
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  private construirPdfComprobantePago(comp: any): jsPDF {
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const M = 14;
    const ANCHO = 210;
    let y = M;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text(this.razonSocial, M, y + 5);
    doc.setFontSize(10);
    doc.text(`N° ${comp.numero}`, ANCHO - M, y + 5, { align: 'right' });
    y += 10;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(`RUC: ${this.rucProveedor}`, M, y);
    y += 7;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('COMPROBANTE DE PAGO DE SALDO', M, y);
    y += 3;
    doc.setDrawColor(13, 148, 136);
    doc.setLineWidth(0.6);
    doc.line(M, y, ANCHO - M, y);
    y += 8;

    const seccion = (titulo: string) => {
      doc.setFillColor(204, 251, 241);
      doc.rect(M, y - 4.5, ANCHO - M * 2, 7, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.text(titulo, M + 2, y);
      y += 7;
    };
    const fila = (etiqueta: string, valor: string, negrita = false) => {
      const lineas: string[] = doc.splitTextToSize(valor || '-', ANCHO - M * 2 - 60);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.text(`${etiqueta}:`, M + 2, y);
      doc.setFont('helvetica', negrita ? 'bold' : 'normal');
      doc.text(lineas, M + 60, y);
      y += lineas.length * 5 + 1.5;
    };

    seccion('DATOS DEL PAGO');
    fila('Fecha y hora', comp.fechaTexto);
    fila('Cliente', String(comp.cliente || '-').toUpperCase());
    fila(comp.series.length > 1 ? 'Cilindros N°' : 'Cilindro N°', comp.series.join(', ') || '-');
    fila('Medio de pago', comp.medio, true);
    y += 4;

    seccion('DETALLE DEL PRÉSTAMO');
    fila('Monto total', this.formatoMontoPrestamo(comp.moneda, comp.total));
    fila('Dejó a cuenta antes', this.formatoMontoPrestamo(comp.moneda, comp.aCuentaAntes));
    fila('Saldo pagado ahora', this.formatoMontoPrestamo(comp.moneda, comp.saldoPagado), true);
    fila('Resta por pagar', this.formatoMontoPrestamo(comp.moneda, 0), true);
    y += 26;

    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.3);
    doc.line(M + 8, y, M + 78, y);
    doc.line(ANCHO - M - 78, y, ANCHO - M - 8, y);
    y += 5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('RECIBIDO POR', M + 43, y, { align: 'center' });
    doc.text('CLIENTE', ANCHO - M - 43, y, { align: 'center' });
    y += 4.5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(comp.usuario || this.razonSocial, M + 43, y, { align: 'center' });
    doc.text(String(comp.cliente || '').toUpperCase(), ANCHO - M - 43, y, { align: 'center' });

    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Documento interno de control de pagos. No es un comprobante electrónico de SUNAT.', ANCHO / 2, 285, { align: 'center' });
    doc.setTextColor(0, 0, 0);
    return doc;
  }

  /**
   * Cancela el saldo: el monto a cuenta pasa a ser el total y lo que resta queda en 0 (así cuadran los montos
   * que exige la base). Lo que había dejado a cuenta antes queda anotado, con la fecha y el detalle del pago.
   */
  private async ejecutarCancelarSaldo(p: any, saldo: number, detalle: string) {
    this.cancelandoSaldo = true;
    this.cdRef.detectChanges();

    // Datos para el comprobante (antes de que la pantalla actualice los montos)
    const aCuentaAntes = Number(p.aCuenta) || 0;
    const series: string[] = Array.from(new Set(
      [...this.cilindrosRecojo.map(i => i.ficha), ...this.cilindrosEnSalida]
        .filter((c: any) => c?._prestamo?.salidaId === p.salidaId)
        .map((c: any) => String(c.numero_serie || ''))
        .filter((x: string) => !!x)
    ));
    const delPago = this.cilindrosRecojo.find(i => i.ficha?._prestamo?.salidaId === p.salidaId);
    const cliente = String(delPago?.ficha?._clienteNombre || delPago?.origen || '');

    try {
      const { data: sal, error: errLeer } = await this.supabase.supabase
        .from('salida_cilindros')
        .select('garantia_nota')
        .eq('id', p.salidaId)
        .maybeSingle();
      if (errLeer) throw errLeer;

      const linea = `Saldo ${this.formatoMontoPrestamo(p.moneda, saldo)} cancelado el ${this.formatoFechaHora(new Date())}` +
        ` (antes dejó a cuenta ${this.formatoMontoPrestamo(p.moneda, p.aCuenta)})` +
        (detalle ? ` (${detalle})` : '');
      const nota = [sal?.garantia_nota, linea].filter((x: any) => !!x).join(' · ');

      const { error } = await this.supabase.supabase
        .from('salida_cilindros')
        .update({ garantia_monto: Number(p.total), garantia_restante: 0, garantia_nota: nota })
        .eq('id', p.salidaId);
      if (error) throw error;

      // Se refleja en pantalla en todos los cilindros que comparten esa salida
      [...this.cilindrosRecojo.map(i => i.ficha), ...this.cilindrosEnSalida].forEach((c: any) => {
        if (c?._prestamo?.salidaId === p.salidaId) {
          c._prestamo.aCuenta = Number(p.total);
          c._prestamo.restante = 0;
        }
      });
      this.mostrarToast('Saldo cancelado. Ya puedes registrar el recojo.', 'success');

      // Comprobante del pago
      const ahora = new Date();
      const z = (n: number) => String(n).padStart(2, '0');
      this.comprobantePago = {
        numero: `PS-${ahora.getFullYear()}${z(ahora.getMonth() + 1)}${z(ahora.getDate())}-${z(ahora.getHours())}${z(ahora.getMinutes())}${z(ahora.getSeconds())}`,
        fechaTexto: this.formatoFechaHora(ahora),
        cliente,
        series: series.length ? series : [String(delPago?.ficha?.numero_serie || '')].filter(x => !!x),
        medio: detalle,
        moneda: p.moneda,
        total: Number(p.total),
        aCuentaAntes,
        saldoPagado: saldo,
        usuario: await this.nombreUsuarioActual()
      };
      this.modalComprobanteAbierto = true;
    } catch (err: any) {
      console.error('No se pudo registrar el pago del saldo:', err);
      this.mostrarToast('No se pudo registrar el pago: ' + (err?.message || 'Intente de nuevo'), 'danger');
    } finally {
      this.cancelandoSaldo = false;
      this.cdRef.detectChanges();
    }
  }

  /**
   * Abre WhatsApp (o el correo, según el medio que se registró para ese cliente) con un
   * recordatorio ya escrito. La persona solo presiona "enviar". Incluye todos los cilindros
   * que ese cliente tiene pendientes de devolver.
   */
  recordarAlCliente(cil: any, event?: Event) {
    event?.stopPropagation();

    const clienteId = cil?._est?.clienteId;
    const nombre = cil._clienteNombre || 'cliente';
    const pendientes = this.cilindrosEnSalida.filter((c: any) => c._est?.clienteId === clienteId);

    // Los cilindros de una misma salida comparten fecha de término y pago: se agrupan en un bloque
    const grupos = new Map<string, any[]>();
    pendientes.forEach((c: any) => {
      const clave = String(c._prestamo?.salidaId ?? 'sin-datos');
      grupos.set(clave, [...(grupos.get(clave) || []), c]);
    });

    const bloques = Array.from(grupos.values()).map((lista: any[]) => {
      const series = lista
        .map((c: any) => `${c.numero_serie}${c.tipo_gas ? ' (' + c.tipo_gas + ')' : ''}`)
        .join(', ');
      const p = lista[0]._prestamo;

      let texto = `• ${lista.length > 1 ? 'Cilindros' : 'Cilindro'} N° ${series}`;
      if (p?.vence) {
        const vencido = p.vence.getTime() < Date.now() ? ' (ya venció)' : '';
        texto += `\n   Fecha de término del préstamo: ${this.formatoFechaHora(p.vence)}${vencido}`;
      }
      if (p && p.total !== null && p.aCuenta !== null) {
        texto += `\n   Monto total: ${this.formatoMontoPrestamo(p.moneda, p.total)}` +
                 `\n   Dejó a cuenta: ${this.formatoMontoPrestamo(p.moneda, p.aCuenta)}` +
                 `\n   Resta por pagar: ${this.formatoMontoPrestamo(p.moneda, p.restante ?? (p.total - p.aCuenta))}`;
      }
      return texto;
    });

    const mensaje =
      `Hola ${nombre}, le saludamos de ${this.razonSocial}. Le recordamos que tiene en su poder:\n\n` +
      `${bloques.join('\n\n')}\n\n` +
      `Le agradecemos coordinar su devolución. Gracias.`;

    const telefono = this.normalizarTelefonoPeru(cil._clienteTelefono);
    const correo = cil._clienteEmail;
    const prefiereCorreo = cil._medioAlerta === 'CORREO' || (!telefono && !!correo);

    if (prefiereCorreo) {
      if (!/^\S+@\S+\.\S+$/.test(correo)) {
        this.mostrarToast('Este cliente no tiene un correo válido registrado.', 'warning');
        return;
      }
      const asunto = `Recordatorio de devolución de cilindros - ${this.razonSocial}`;
      this.archivos.abrirEnlace(`mailto:${correo}?subject=${encodeURIComponent(asunto)}&body=${encodeURIComponent(mensaje)}`);
      return;
    }

    if (!telefono) {
      this.mostrarToast('Este cliente no tiene un teléfono registrado.', 'warning');
      return;
    }
    this.archivos.enviarWhatsapp(telefono, mensaje);
  }

  /** Deja solo dígitos y agrega el 51 de Perú si falta (celular de 9 dígitos). */
  private normalizarTelefonoPeru(valor: string): string {
    const digitos = String(valor || '').replace(/\D/g, '');
    if (digitos.length === 9) return '51' + digitos;
    if (digitos.length === 11 && digitos.startsWith('51')) return digitos;
    return digitos.length >= 9 ? digitos : '';
  }

  filtrarListaCilindros(event?: any) {
    if (event) {
      this.terminoBusquedaLista = (event?.detail?.value || '').toString();
    }

    const termino = this.terminoBusquedaLista.toLowerCase().trim();
    const base = this.fechaFiltroLista
      ? this.cilindrosEnSalida.filter((c: any) => c._fechaSalidaISO === this.fechaFiltroLista)
      : this.cilindrosEnSalida;

    if (!termino) {
      this.cilindrosEnSalidaFiltrados = [...base];
      return;
    }

    this.cilindrosEnSalidaFiltrados = base.filter((c: any) => {
      const serie = String(c.numero_serie || '').toLowerCase();
      const cliente = String(c._clienteNombre || '').toLowerCase();
      const gas = String(c.tipo_gas || '').toLowerCase();
      return serie.includes(termino) || cliente.includes(termino) || gas.includes(termino);
    });
  }

  /** Se eligió una fecha en la lista de cilindros por recoger. */
  alCambiarFechaLista(event: any) {
    this.fechaFiltroLista = (event?.detail?.value || event?.target?.value || '').toString().slice(0, 10);
    this.filtrarListaCilindros();
    this.cdRef.detectChanges();
  }

  /** Atajos: 0 = hoy, 1 = ayer, 2 = anteayer... */
  fechaListaRapida(diasAtras: number) {
    const d = new Date();
    d.setDate(d.getDate() - diasAtras);
    this.fechaFiltroLista = this.fechaLocalISO(d);
    this.filtrarListaCilindros();
    this.cdRef.detectChanges();
  }

  limpiarFechaLista() {
    this.fechaFiltroLista = '';
    this.filtrarListaCilindros();
    this.cdRef.detectChanges();
  }

  get fechaListaEsHoy(): boolean {
    return this.fechaFiltroLista === this.fechaLocalISO(new Date());
  }

  get fechaListaEsAyer(): boolean {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return this.fechaFiltroLista === this.fechaLocalISO(d);
  }

  /** Texto del filtro de fecha activo ("23/11/2026"). */
  get fechaFiltroListaTexto(): string {
    if (!this.fechaFiltroLista) return '';
    const [a, m, d] = this.fechaFiltroLista.split('-');
    return `${d}/${m}/${a}`;
  }

  /**
   * Se toca un cilindro de la lista para agregarlo al recojo (ya sabemos que salió porque
   * así se armó la lista); si ya estaba agregado, se quita. Se pueden tocar varios.
   */
  seleccionarCilindroDeLista(cil: any) {
    const serie = normalizarSerie(cil.numero_serie);
    if (this.modoRecojo === 'proveedor') {
      const iProv = this.filasProveedor.findIndex(f => normalizarSerie(f.serie) === serie);
      if (iProv >= 0) {
        this.filasProveedor = this.filasProveedor.filter((_, idx) => idx !== iProv);
        this.cdRef.detectChanges();
      } else {
        this.agregarCilindroProveedor(cil.numero_serie);
      }
      return;
    }
    const idx = this.cilindrosRecojo.findIndex(it => normalizarSerie(it.ficha?.numero_serie) === serie);
    if (idx >= 0) this.quitarCilindroRecojo(idx);
    else this.agregarItemRecojo(cil, cil._clienteNombre || 'Cliente no especificado', 'lista', null);
    this.cdRef.detectChanges();
  }

  estaEnRecojo(cil: any): boolean {
    const serie = normalizarSerie(cil?.numero_serie);
    if (this.modoRecojo === 'proveedor') return this.filasProveedor.some(f => normalizarSerie(f.serie) === serie);
    return this.cilindrosRecojo.some(it => normalizarSerie(it.ficha?.numero_serie) === serie);
  }

  /** Cilindros de la lista que salieron en la MISMA salida que `cil` (incluido él). */
  private miembrosDelGrupo(cil: any): any[] {
    const clave = cil?._grupoKey;
    if (!clave) return [];
    return this.cilindrosEnSalida.filter((c: any) => c._grupoKey === clave);
  }

  /** ¿Ya están seleccionados todos los cilindros de esa salida? */
  grupoCompleto(cil: any): boolean {
    const m = this.miembrosDelGrupo(cil);
    return m.length > 0 && m.every((c: any) => this.estaEnRecojo(c));
  }

  /**
   * Se toca la etiqueta "Salida de N cilindros": se seleccionan de una vez TODOS los cilindros
   * de esa salida (los que faltan). Si ya estaban todos seleccionados, se quitan todos.
   */
  async seleccionarGrupo(cil: any, event?: Event) {
    event?.stopPropagation();
    const miembros = this.miembrosDelGrupo(cil);
    if (miembros.length === 0) return;
    const faltan = miembros.filter((c: any) => !this.estaEnRecojo(c));

    // Ya estaban todos: se quitan todos
    if (faltan.length === 0) {
      const series = new Set(miembros.map((c: any) => normalizarSerie(c.numero_serie)));
      if (this.modoRecojo === 'proveedor') {
        this.filasProveedor = this.filasProveedor.filter(f => !series.has(normalizarSerie(f.serie)));
      } else {
        this.cilindrosRecojo = this.cilindrosRecojo.filter(it => !series.has(normalizarSerie(it.ficha?.numero_serie)));
      }
      this.mostrarToast(`Se quitaron ${miembros.length} cilindro(s) de esa salida.`, 'medium');
      this.cdRef.detectChanges();
      return;
    }

    if (this.modoRecojo === 'proveedor') {
      try {
        const series = faltan.map((c: any) => normalizarSerie(c.numero_serie));
        const inventario = await this.buscarInventarioPorSeries(series);
        const nuevas: FilaProveedor[] = [];
        for (const c of faltan) {
          const inv = inventario.get(normalizarSerie(c.numero_serie));
          const est: EstadoCilindro | undefined = c._est;
          if (!inv || !est) continue;
          if (!this.almacenProveedor && est.almacenDestinoId) {
            const alm = this.listaAlmacenes.find((a: any) => a.id === est.almacenDestinoId);
            if (alm) this.almacenProveedor = alm.nombre;
          }
          nuevas.push(await this.armarFilaProveedor(inv, est));
        }
        this.filasProveedor = [...this.filasProveedor, ...nuevas];
        this.mostrarToast(`Se seleccionaron ${nuevas.length} cilindro(s) de la salida.`, 'success');
      } catch (err: any) {
        console.error('Error al seleccionar la salida completa:', err);
        this.mostrarToast('No se pudo seleccionar la salida: ' + (err?.message || ''), 'danger');
      }
    } else {
      faltan.forEach((c: any) => this.agregarItemRecojo(c, c._clienteNombre || 'Cliente no especificado', 'lista', null));
      this.mostrarToast(`Se seleccionaron ${faltan.length} cilindro(s) de la salida.`, 'success');
    }
    this.cdRef.detectChanges();
  }

  /** Cilindros de la MISMA salida que `cil` que siguen sin recogerse y aún no están en la lista. */
  pendientesDeSalida(cil: any): any[] {
    const id = cil?._prestamo?.salidaId;
    if (!id || this.modoRecojo === 'proveedor') return [];
    return this.cilindrosEnSalida.filter((c: any) => c?._prestamo?.salidaId === id && !this.estaEnRecojo(c));
  }

  /** ¿Hay más cilindros de esa salida por agregar (además del que se está viendo)? */
  hayMasDeLaSalida(cil: any): boolean {
    const faltan = this.pendientesDeSalida(cil).length;
    return this.estaEnRecojo(cil) ? faltan > 0 : faltan > 1;
  }

  /** Agrega de una vez todos los cilindros que salieron juntos (en la misma salida) y siguen sin recogerse. */
  async agregarRestoDeSalida(cil: any, event?: Event) {
    event?.stopPropagation();
    if (!cil?._prestamo?.salidaId) return;
    if (this.cilindrosEnSalida.length === 0) await this.cargarCilindrosEnSalida();

    const faltan = this.pendientesDeSalida(cil);
    if (faltan.length === 0) {
      this.mostrarToast('No quedan más cilindros de esa salida por recoger.', 'warning');
      return;
    }
    faltan.forEach((c: any) => this.agregarItemRecojo(c, c._clienteNombre || 'Cliente no especificado', 'lista', null));
    this.mostrarToast(`Se agregaron ${faltan.length} cilindro(s) de la misma salida.`, 'success');
    this.cdRef.detectChanges();
  }

  /** Despliega / pliega la tarjeta de un cilindro (cliente, estado y motivo del servicio). */
  alternarItem(it: ItemRecojo, event?: Event) {
    event?.stopPropagation();
    it.abierto = !it.abierto;
    this.cdRef.detectChanges();
  }

  quitarCilindroRecojo(i: number) {
    this.cilindrosRecojo = this.cilindrosRecojo.filter((_, idx) => idx !== i);
  }

  private agregarItemRecojo(ficha: any, origen: string, metodo: ItemRecojo['metodo'], traza: TrazaIA | null) {
    this.cilindrosRecojo = [...this.cilindrosRecojo, {
      ficha,
      cliente: origen,
      origen,
      estado: 'Devolucion',          // mientras se revisa de quién es: se asume ELECTRAMETAL (devolución)
      servicios: this.serviciosRecojo.map(sv => ({ ...sv, marcado: false, costo: null, marca: '' })),
      metodo,
      traza,
      abierto: false,
      esDeElectrametal: true
    }];
    const item = this.cilindrosRecojo[this.cilindrosRecojo.length - 1];
    this.metodoIdentificacion = 'manual';
    this.trazaIAActual = null;
    // En segundo plano se revisa de quién es el cilindro
    this.marcarDevolucionSiEsDeElectrametal(item);
  }

  /**
   * Un cilindro de propiedad de ELECTRAMETAL (prestado al cliente) se registra como DEVOLUCIÓN, sin orden de
   * servicio. Un cilindro de propiedad del cliente SÍ lleva orden de servicio. La propiedad se toma de su
   * ingreso original (`ingreso_cilindros.propiedad`); los reingresos que dejan los recojos no cuentan, porque
   * siempre se anotan a nombre de ELECTRAMETAL. Si no se puede saber, se asume que es de ELECTRAMETAL.
   */
  private async esDeElectrametal(ficha: any): Promise<boolean> {
    return (await this.propiedadDelCilindro(ficha)).deElectrametal;
  }

  /**
   * De quién es el cilindro: MISMA regla que el Despacho (salida). Se mira `cilindros.cliente_id`:
   *  - vacío, o apunta al registro de ELECTRAMETAL en `clientes`  -> es de ELECTRAMETAL (se prestó: al recogerlo es DEVOLUCIÓN)
   *  - apunta a otro cliente                                      -> es del cliente (si lo recoge por un servicio: ORDEN DE SERVICIO)
   *  - ese cliente es en realidad un proveedor (mismo RUC)        -> del proveedor
   */
  private async propiedadDelCilindro(ficha: any): Promise<{ deElectrametal: boolean; texto: string }> {
    const id = ficha?.cliente_id;
    if (id === null || id === undefined || id === '') {
      return { deElectrametal: true, texto: 'ELECTRAMETAL' };
    }
    try {
      const { data, error } = await this.supabase.supabase
        .from('clientes')
        .select('nombre_razon_social, num_documento, tipo_documento')
        .eq('id', id)
        .maybeSingle();
      if (error) console.warn('No se pudo leer el dueño del cilindro:', error);
      const nombre = String(data?.nombre_razon_social || '').trim().toUpperCase();
      const doc = String(data?.num_documento || '').trim();
      if (data && (doc === this.rucProveedor || nombre.includes('ELECTRAMETAL'))) {
        return { deElectrametal: true, texto: 'ELECTRAMETAL' };
      }
      if (doc) {
        const prov = this.listaProveedores.find((p: any) => String(p.ruc || '').trim() === doc);
        if (prov) return { deElectrametal: false, texto: `Proveedor: ${String(prov.razon_social || nombre).toUpperCase()}` };
      }
      return { deElectrametal: false, texto: `Cliente: ${nombre || 'SIN NOMBRE'}` };
    } catch (err) {
      console.warn('No se pudo revisar de quién es el cilindro:', err);
      return { deElectrametal: true, texto: 'ELECTRAMETAL (sin dato)' };
    }
  }

  private async marcarDevolucionSiEsDeElectrametal(it: ItemRecojo) {
    const r = await this.propiedadDelCilindro(it.ficha);
    it.propiedad = r.texto;
    if (!it.propiedadManual) {                 // si ya lo eligió a mano en "Cilindro de:", no se pisa
      it.esDeElectrametal = r.deElectrametal;
      it.estado = r.deElectrametal ? 'Devolucion' : 'Vacío';
    }
    this.cdRef.detectChanges();
  }

  /** El usuario elige de quién es el cilindro: ELECTRAMETAL = devolución; Cliente = orden de servicio. */
  fijarPropiedad(it: ItemRecojo, deElectrametal: boolean, event?: Event) {
    event?.stopPropagation();
    it.propiedadManual = true;
    it.esDeElectrametal = deElectrametal;
    if (deElectrametal) {
      it.estado = 'Devolucion';
    } else if (it.estado === 'Devolucion') {
      it.estado = 'Vacío';
    }
    this.cdRef.detectChanges();
  }

  /** Resumen de la lista: cuántos cilindros, de qué gas y el costo total de los servicios. */
  get resumenCliente(): string {
    const porGas = new Map<string, number>();
    this.cilindrosRecojo.forEach(it => {
      const g = String(it.ficha?.tipo_gas || 'SIN GAS').toUpperCase();
      porGas.set(g, (porGas.get(g) || 0) + 1);
    });
    const gases = Array.from(porGas.entries()).map(([g, n]) => `${g}: ${n}`).join(' · ');
    const costo = this.cilindrosRecojo.reduce((t, it) => t + this.costoFila(it), 0);
    return `Total: ${this.cilindrosRecojo.length} cilindro(s)` + (gases ? ` · ${gases}` : '') + ` · Servicios: S/ ${costo.toFixed(2)}`;
  }

  /** El botón "Registrar Recojo" se habilita con al menos un cilindro, todos salidos, y el almacén elegido. */
  hayCilindrosValidos(): boolean {
    return this.cilindrosRecojo.length > 0 &&
      this.cilindrosRecojo.every(it => haSalido(it.ficha?._est)) &&
      !!this.almacenDestinoId;
  }

  async mostrarAlerta(titulo: string, mensaje: string) {
    const alert = await this.alertController.create({ header: titulo, message: mensaje, buttons: ['OK'] });
    await alert.present();
  }

  /**
   * Resuelve a quién / a dónde fue el cilindro en su última salida. Se hace en
   * una consulta APARTE para que, si falla (RLS distinto en `clientes`, id
   * inexistente), la búsqueda del cilindro en sí no se vea afectada.
   */
  private async resolverNombreCliente(est: EstadoCilindro): Promise<string> {
    if (est.clienteId) {
      try {
        const { data, error } = await this.supabase.supabase
          .from('clientes')
          .select('id, nombre_razon_social')
          .eq('id', est.clienteId)
          .maybeSingle();

        if (!error && data?.nombre_razon_social) {
          return data.nombre_razon_social;
        }
      } catch (err) {
        console.warn('No se pudo resolver el nombre del cliente por id:', err);
      }
    }

    return this.textoDestinoSinCliente(est) || 'Cliente no especificado';
  }

  /**
   * Busca el cilindro por su serie/código QR y lo AGREGA a la lista del recojo (se pueden agregar
   * varios, uno tras otro). Solo se puede recoger un cilindro que SALIÓ (su último movimiento es
   * una salida): si figura dentro de planta, es un recojo duplicado y se bloquea.
   */
  async buscarCilindro() {
    const serie = this.recojo.codigo_qr.trim();
    if (!serie) return;

    // En "Recojo cilindros de proveedor" cada cilindro buscado / escaneado se agrega a la tabla
    if (this.modoRecojo === 'proveedor') {
      await this.agregarCilindroProveedor(serie);
      return;
    }

    await this.agregarCilindroCliente(serie);
  }

  private async agregarCilindroCliente(serie: string) {
    this.buscando = true;
    this.cdRef.detectChanges();

    try {
      // 1) Buscar el cilindro en el inventario SOLO (sin JOIN)
      // La búsqueda no distingue mayúsculas/minúsculas: se prueba la serie tal cual y estandarizada
      let data: any = null;
      let error: any = null;
      for (const candidato of Array.from(new Set([serie, normalizarSerie(serie)])).filter(c => !!c)) {
        const res = await this.supabase.supabase
          .from('cilindros')
          .select('*')
          .ilike('numero_serie', this.escaparIlike(candidato))
          .limit(1)
          .maybeSingle();
        if (res.error) { error = res.error; break; }
        if (res.data) { data = res.data; break; }
      }

      if (error) {
        console.error('Error al buscar el cilindro:', error);
        this.mostrarToast('Error al buscar el cilindro: ' + error.message, 'danger');
        return;
      }

      if (!data) {
        await this.mostrarAlerta('No encontrado', 'No se encontró ningún cilindro con esa serie.');
        return;
      }

      if (this.estaEnRecojo(data)) {
        this.mostrarToast('Ese cilindro ya está en la lista.', 'warning');
        this.recojo.codigo_qr = '';
        return;
      }

      // 2) Estado actual = último movimiento en los historiales
      const estado = await obtenerEstado(this.supabase.supabase, data.numero_serie);

      if (!haSalido(estado)) {
        await this.mostrarAlerta(
          'No se puede recoger',
          `El cilindro ${data.numero_serie} figura EN ALMACÉN (último movimiento: ${estado.movimiento || 'ninguno, nunca ha tenido salida'}), no ha salido. ` +
          `Primero debe registrarse su Salida.`
        );
        return;
      }

      // Solo llega hasta acá si su último movimiento fue una salida
      const ficha = this.armarFicha(data, estado);
      await this.adjuntarDatosPrestamo([ficha]);

      // 3) Resolver el nombre del cliente por separado (best-effort)
      const origen = await this.resolverNombreCliente(estado);
      this.agregarItemRecojo(ficha, origen, this.metodoIdentificacion, this.trazaIAActual);
      this.recojo.codigo_qr = '';

    } catch (err: any) {
      console.error('Error al buscar el cilindro:', err);
      this.mostrarToast('Error al buscar el cilindro: ' + (err?.message || ''), 'danger');
    } finally {
      this.buscando = false;
      this.cdRef.detectChanges();
    }
  }

  /**
   * Escanea el código/serie con la cámara (reconocimiento por Machine
   * Learning), igual que en Ingreso y Salida, y dispara la misma búsqueda
   * que si se hubiera escrito y presionado buscar.
   */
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
          this.recojo.codigo_qr = codigoLeido;
          this.metodoIdentificacion = 'qr';
          this.trazaIAActual = null;
          await this.buscarCilindro();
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

    this.recojo.codigo_qr = resultado.serie;
    this.metodoIdentificacion = 'foto';
    this.trazaIAActual = resultado.traza;
    await this.buscarCilindro();
  }

  /** Escribir a mano anula el origen de una foto, QR o lista previos. */
  alEscribirCodigo() {
    this.metodoIdentificacion = 'manual';
    this.trazaIAActual = null;
  }

  /** Motivo del recojo de un cilindro: lo que se marcó como servicio (o "Llenado" si no se marcó ninguno). */
  private motivoDeItem(it: ItemRecojo): string {
    if (it.estado === 'Devolucion') return 'Devolución';
    const marcados = it.servicios.filter(sv => sv.marcado);
    if (marcados.length === 0) return 'Llenado';
    return marcados.map(sv => sv.nombre + (sv.clave === 'valvula' && sv.marca ? ` (${sv.marca})` : '')).join(', ');
  }

  async guardarRecojo() {
    if (this.cargando) return;

    if (this.cilindrosRecojo.length === 0) {
      this.mostrarToast('Agrega al menos un cilindro a la lista (búscalo, escanéalo o elígelo de la lista).', 'warning');
      return;
    }

    if (!this.almacenDestinoId) {
      this.mostrarToast('Selecciona a qué almacén regresan los cilindros.', 'warning');
      return;
    }

    // Cilindro de ELECTRAMETAL (lo prestó) -> solo DEVOLUCIÓN, sin orden de servicio.
    // Cilindro de un cliente -> orden de servicio. Lo que el usuario eligió a mano en "Cilindro de:" manda.
    await Promise.all(this.cilindrosRecojo.map(async it => {
      if (!it.propiedadManual) {
        const r = await this.propiedadDelCilindro(it.ficha);
        it.esDeElectrametal = r.deElectrametal;
        it.propiedad = r.texto;
      }
      if (it.esDeElectrametal) it.estado = 'Devolucion';
      else if (it.estado === 'Devolucion') it.estado = 'Vacío';
    }));

    const sinCliente = this.cilindrosRecojo.find(it => !it.cliente.trim());
    if (sinCliente) {
      sinCliente.abierto = true;
      this.cdRef.detectChanges();
      this.mostrarToast(`Indica el cliente / lugar de recojo del cilindro ${sinCliente.ficha?.numero_serie}.`, 'warning');
      return;
    }

    // BLOQUEO: solo se recogen cilindros que figuran como salidos.
    const noSalido = this.cilindrosRecojo.find(it => !haSalido(it.ficha?._est));
    if (noSalido) {
      await this.mostrarAlerta(
        'Cilindro no verificado',
        `El cilindro ${noSalido.ficha?.numero_serie} no figura como salido. Quítalo de la lista o búscalo de nuevo.`
      );
      return;
    }

    const sinMarca = this.cilindrosRecojo.find(it => it.servicios.some(sv => sv.clave === 'valvula' && sv.marcado && !sv.marca));
    if (sinMarca) {
      sinMarca.abierto = true;
      this.cdRef.detectChanges();
      this.mostrarToast(`En "Cambio de válvula" del cilindro ${sinMarca.ficha?.numero_serie} elige el tipo de marca: China o Americana.`, 'warning');
      return;
    }

    this.cargando = true;
    this.cdRef.detectChanges();

    const db = this.supabase.supabase;
    const fechaRecojo = new Date();

    try {
      const usuario = await this.nombreUsuarioActual();

      // Foto de los datos de cada cilindro para el comprobante y la orden (antes de limpiar nada)
      const paquetes: { item: ItemRecojo; serie: string; comprobante: any; orden: any }[] = [];
      for (const it of this.cilindrosRecojo) {
        const comprobante = await this.armarComprobante(it, fechaRecojo, usuario);
        const orden = await this.armarOrdenServicio(it, fechaRecojo, comprobante);
        paquetes.push({ item: it, serie: normalizarSerie(it.ficha.numero_serie), comprobante, orden });
      }

      // RE-VERIFICACIÓN: alguien más pudo haberlos recogido desde otro celular
      // mientras tenías este formulario abierto (evita recojos duplicados).
      const yaRecogidos: ItemRecojo[] = [];
      for (const pq of paquetes) {
        const estadoActual = await obtenerEstado(db, pq.serie);
        if (!haSalido(estadoActual)) yaRecogidos.push(pq.item);
      }
      if (yaRecogidos.length > 0) {
        this.cilindrosRecojo = this.cilindrosRecojo.filter(it => !yaRecogidos.includes(it));
        this.cargando = false;
        this.cdRef.detectChanges();
        await this.mostrarAlerta(
          'Ya no se puede recoger',
          `Estos cilindros ya fueron recogidos (o ya no figuran como salidos) mientras completabas el formulario: ` +
          `${yaRecogidos.map(it => it.ficha?.numero_serie).join(', ')}. Se quitaron de la lista; revisa y vuelve a registrar.`
        );
        return;
      }

      // Las firmas se piden ANTES de registrar el recojo. Sin firma no se registra nada.
      // Una firma de cliente vale para todos los cilindros del mismo cliente; la de quien recoge se pide una sola vez.
      const grupos = new Map<string, typeof paquetes>();
      paquetes.forEach(pq => {
        const clave = String(pq.orden.cliente || '').trim().toUpperCase();
        grupos.set(clave, [...(grupos.get(clave) || []), pq]);
      });

      this.cargando = false;
      this.cdRef.detectChanges();

      let firmaUsuarioPrevia: string | null = null;
      for (const lista of grupos.values()) {
        const varias = lista.length > 1;
        const serviciosFirma = lista.flatMap(pq => pq.orden.servicios.map((sv: any) => ({
          nombre: varias ? `${pq.orden.serie} · ${sv.nombre}` : sv.nombre,
          detalle: sv.detalle,
          costo: sv.costo
        })));
        const firmas = await this.pedirFirmasRecojo({
          cliente: lista[0].orden.cliente,
          sinOrden: lista.every(pq => pq.orden.sinOrden),
          serie: lista.map(pq => pq.orden.serie).join(', '),
          servicios: serviciosFirma,
          total: serviciosFirma.reduce((t: number, sv: any) => t + sv.costo, 0)
        }, 'Cliente', usuario, firmaUsuarioPrevia);
        if (!firmas) {
          await this.mostrarAlerta('Falta la firma', 'Sin la firma de quien recoge y del cliente no se puede registrar el recojo. No se guardó nada.');
          return;
        }
        firmaUsuarioPrevia = firmas.usuario;
        lista.forEach(pq => {
          pq.orden.firmaUsuario = firmas.usuario;
          pq.orden.firma = firmas.cliente;
          // Las firmas salen en el comprobante de devolución
          pq.comprobante.firmaUsuario = firmas.usuario;
          pq.comprobante.firmaCliente = firmas.cliente;
        });
      }

      this.cargando = true;
      this.cdRef.detectChanges();

      // Registro de cada cilindro. Con el recojo el cilindro vuelve a estar DENTRO: el estado
      // se calcula desde el historial, no hace falta actualizar la tabla `cilindros`.
      const registrados: typeof paquetes = [];
      let errorMsg = '';
      for (const pq of paquetes) {
        const it = pq.item;
        try {
          const motivo = this.motivoDeItem(it);
          const { error } = await db
            .from('recojos')
            .insert([{
              codigo_qr: pq.serie,
              cliente: it.cliente.trim(),
              estado: it.estado,
              motivo,
              observaciones: this.recojo.observaciones,
              almacen_destino_id: this.almacenDestinoId,
              fecha_recojo: fechaRecojo.toISOString()
            }]);
          if (error) throw error;

          // El cilindro vuelve a ingresar al almacén: se deja un registro en el Historial de
          // Ingresos. Es un paso secundario: si falla, el recojo igual queda bien guardado.
          await this.registrarReingreso(it, pq.serie, motivo, usuario);

          // Orden de servicio automática (queda PENDIENTE para planta / almacén) y sus firmas.
          // Las devoluciones del cliente no generan orden de servicio.
          if (!pq.orden.sinOrden) {
            pq.orden.id = await this.guardarOrdenServicio(pq.orden);
            if (pq.orden.id && pq.orden.firma) await this.guardarFirmaOrden(pq.orden.id, pq.orden.firma);
            if (pq.orden.id && pq.orden.firmaUsuario) await this.guardarFirmaUsuarioOrden(pq.orden.id, pq.orden.firmaUsuario);
          } else if (pq.orden.firma || pq.orden.firmaUsuario) {
            // Devolución del cliente: no hay orden de servicio, pero las firmas se guardan en una fila
            // de DEVOLUCIÓN (sin servicios ni costo) para que el historial muestre el documento firmado.
            const idDevolucion = await this.guardarDevolucionFirmada(pq.orden);
            if (idDevolucion && pq.orden.firma) await this.guardarFirmaOrden(idDevolucion, pq.orden.firma);
            if (idDevolucion && pq.orden.firmaUsuario) await this.guardarFirmaUsuarioOrden(idDevolucion, pq.orden.firmaUsuario);
          }

          registrados.push(pq);
          this.cilindrosRecojo = this.cilindrosRecojo.filter(x => x !== it);
        } catch (err: any) {
          console.error('Error al guardar el recojo:', err);
          errorMsg = `${pq.orden.serie}: ${err?.message || 'Intente de nuevo'}`;
          break;
        }
      }

      if (registrados.length > 0) {
        const nombreAlmacen = this.obtenerNombreAlmacenDestino();
        this.mostrarToast(
          registrados.length === 1
            ? `Recojo registrado. Cilindro de vuelta en ${nombreAlmacen}, a nombre de ${this.razonSocial}.`
            : `${registrados.length} recojos registrados. Cilindros de vuelta en ${nombreAlmacen}, a nombre de ${this.razonSocial}.`,
          'success'
        );
      }
      if (errorMsg) {
        this.mostrarToast(
          `Error al guardar ${errorMsg}` + (registrados.length > 0 ? ` Se registraron ${registrados.length} de ${paquetes.length}; los demás siguen en la lista.` : ''),
          'danger'
        );
      }

      if (this.cilindrosRecojo.length === 0) this.resetFormulario();

      if (registrados.length > 0) {
        await this.ofrecerRecojoCliente(registrados.map(pq => pq.orden), registrados.map(pq => pq.comprobante));
      }

    } catch (error: any) {
      console.error('Error al guardar el recojo:', error);
      this.mostrarToast('Error al guardar: ' + (error.message || 'Intente de nuevo'), 'danger');
    } finally {
      this.cargando = false;
      this.cdRef.detectChanges();
    }
  }

  /**
   * Registra en `ingreso_cilindros` el regreso del cilindro al almacén, para
   * que vuelva a aparecer en el Historial de Ingresos con la fecha y el
   * almacén de ESTE regreso (y no con los de su primer ingreso).
   */
  private async registrarReingreso(it: ItemRecojo, serie: string, motivo: string, nombreUsuario: string) {
    try {
      const cil = it.ficha || {};
      const userRes = await this.supabase.supabase.auth.getUser();
      const usuarioId = userRes?.data?.user?.id || null;

      const detalle = [
        `Recojo de ${it.cliente.trim()}`,
        `Estado: ${it.estado}`,
        `Motivo: ${motivo}`,
        this.recojo.observaciones ? this.recojo.observaciones.trim() : ''
      ].filter(t => t !== '').join(' | ');

      const { error } = await this.supabase.supabase
        .from('ingreso_cilindros')
        .insert([{
          propiedad: 'ELECTRAMETAL',
          cliente_id: null,
          estado: it.estado === 'Vacío' ? 'VACIO' : 'DEVOLUCION',
          almacen_id: this.almacenDestinoId,
          observacion: detalle,
          cilindros_ingresados: [{
            numero_serie: normalizarSerie(serie),
            tipo_gas: cil.tipo_gas || '',
            registrado_por: nombreUsuario,
            capacidad: this.capacidadTexto(cil),
            // Trazabilidad de la identificación. Va aquí, en el JSONB del
            // reingreso, y no en la tabla `recojos`: esa tabla tiene columnas
            // fijas y un campo desconocido haría fallar el guardado.
            metodo_identificacion: it.metodo,
            ...(it.traza ? { ia: it.traza } : {})
          }],
          usuario_id: usuarioId
        }]);

      if (error) {
        console.error('El recojo se guardó, pero no se pudo registrar el reingreso en el historial:', error);
        this.mostrarToast('Recojo guardado, pero no se pudo anotar el reingreso en el Historial de Ingresos.', 'warning');
      }
    } catch (err) {
      console.error('Error inesperado al registrar el reingreso:', err);
    }
  }

  // ===== COMPROBANTE DE DEVOLUCIÓN EN PDF =====

  /** Nombre de quien tiene la sesión abierta (el que registra el recojo). */
  private async nombreUsuarioActual(): Promise<string> {
    let email = '';
    let id: any = null;
    try {
      const { data } = await this.supabase.supabase.auth.getUser();
      const u: any = data?.user;
      if (u) {
        const m: any = u.user_metadata || {};
        const n = m['nombre'] || m['nombres'] || m['name'] || m['full_name'] || m['display_name'];
        if (n) return String(n);
        email = u.email || '';
        id = u.id;
      }
    } catch { /* se sigue con la búsqueda por tabla */ }

    if (id) {
      for (const tabla of ['perfiles', 'usuarios', 'profiles']) {
        try {
          const { data, error } = await this.supabase.supabase.from(tabla).select('*').eq('id', id).maybeSingle();
          if (!error && data) {
            const n = (data as any).nombre_completo || (data as any).nombre || (data as any).nombres
              || (data as any).full_name || (data as any).name || (data as any).email || (data as any).correo;
            if (n) return String(n);
          }
        } catch { /* la tabla puede no existir */ }
      }
    }
    return email || 'Usuario no identificado';
  }

  /** Nombre del usuario que registró algo (por su id), buscando en la tabla de perfiles. '' si no se encuentra. */
  private async nombreUsuarioPorId(id: any): Promise<string> {
    for (const tabla of ['perfiles', 'usuarios', 'profiles']) {
      try {
        const { data, error } = await this.supabase.supabase.from(tabla).select('*').eq('id', id).maybeSingle();
        if (!error && data) {
          const n = (data as any).nombre_completo || (data as any).nombre || (data as any).nombres
            || (data as any).full_name || (data as any).name || (data as any).email || (data as any).correo;
          if (n) return String(n);
        }
      } catch { /* la tabla puede no existir */ }
    }
    return '';
  }

  /**
   * Reúne todo lo que lleva el comprobante: datos del recojo, del cliente que
   * devuelve (con su dirección, si se puede leer) y todas las características
   * del cilindro. Se arma ANTES de limpiar el formulario.
   */
  private async armarComprobante(it: ItemRecojo, fechaRecojo: Date, usuario: string): Promise<any> {
    const cil = it.ficha || {};
    const est: EstadoCilindro | undefined = cil._est;
    const nombreCliente = it.cliente.trim();

    let cliente: any = { nombre: nombreCliente, documento: '', direccion: '' };
    if (est?.clienteId) {
      try {
        const { data } = await this.supabase.supabase
          .from('clientes')
          .select('nombre_razon_social, tipo_documento, num_documento, direccion')
          .eq('id', est.clienteId)
          .maybeSingle();
        if (data) {
          cliente = {
            nombre: data.nombre_razon_social || nombreCliente,
            documento: `${data.tipo_documento || 'DOC'}: ${data.num_documento || '-'}`,
            direccion: data.direccion || ''
          };
        }
      } catch (err) {
        console.warn('No se pudieron leer los datos del cliente para el comprobante:', err);
      }
    }

    return {
      fechaRecojo,
      usuario,
      fechaSalida: cil.fecha_ultima_salida ? new Date(cil.fecha_ultima_salida) : null,
      almacenOrigen: this.obtenerNombreAlmacenOrigen(cil),
      almacenDestino: this.obtenerNombreAlmacenDestino(),
      cliente,
      estado: it.estado,
      motivo: this.motivoDeItem(it),
      observaciones: (this.recojo.observaciones || '').trim(),
      cilindro: { ...cil, _est: undefined }
    };
  }

  /** Tras guardar el recojo: ofrece las órdenes de servicio y los comprobantes antes de volver al inicio. */
  private async ofrecerRecojoCliente(ordenes: any[], comprobantes: any[]) {
    const conOrden = ordenes.filter(o => !o.sinOrden);   // las devoluciones no tienen orden de servicio
    const varias = conOrden.length > 1;
    const almacen = comprobantes[0]?.almacenDestino || 'el almacén';

    // Las órdenes se envían por cliente: cada uno recibe solo las suyas
    const grupos = new Map<string, any[]>();
    conOrden.forEach(o => {
      const clave = String(o.cliente || '').trim().toUpperCase();
      grupos.set(clave, [...(grupos.get(clave) || []), o]);
    });
    const variosClientes = grupos.size > 1;

    const alert = await this.alertController.create({
      header: 'Recojo registrado',
      message: conOrden.length === 0
        ? (ordenes.length > 1
          ? `${ordenes.length} cilindros regresaron a ${almacen}. Se registró su devolución.`
          : `El cilindro ${ordenes[0]?.serie || ''} regresó a ${almacen}. Se registró su devolución.`)
        : (varias
          ? `${ordenes.length} cilindros regresaron a ${almacen}. Se generaron sus órdenes de servicio.`
          : `El cilindro ${ordenes[0]?.serie || ''} regresó a ${almacen}. Se generó su orden de servicio.`),
      backdropDismiss: false,
      buttons: [
        ...Array.from(grupos.values()).flatMap(lista => {
          const sufijo = variosClientes ? ` a ${lista[0].cliente}` : '';
          const plural = lista.length > 1;
          return [
            {
              text: plural ? `Órdenes de servicio${variosClientes ? ' de ' + lista[0].cliente : ''} (un solo PDF / imprimir)` : 'Orden de servicio (PDF / imprimir)',
              handler: () => { this.descargarOrdenServicio(this.ordenConLista(lista)); return false; }   // deja el aviso abierto
            },
            {
              text: `Enviar ${plural ? 'órdenes' : 'orden'} por WhatsApp${sufijo}`,
              handler: () => { this.enviarOrdenWhatsapp(this.ordenCombinada(lista)); return false; }
            },
            {
              text: `Enviar ${plural ? 'órdenes' : 'orden'} por correo${sufijo}`,
              handler: () => { this.enviarOrdenCorreo(this.ordenCombinada(lista)); return false; }
            }
          ];
        }),
        {
          text: comprobantes.length > 1 ? 'Comprobantes de devolución (PDF)' : 'Comprobante de devolución (PDF)',
          handler: () => { this.descargarComprobante(comprobantes); return false; }
        },
        {
          text: 'Cerrar',
          role: 'cancel'   // solo cierra el aviso: se queda en esta pantalla, con el formulario limpio para el siguiente recojo
        }
      ]
    });
    await alert.present();
  }

  private fmtFecha(d: Date | null): string {
    return d && !isNaN(d.getTime())
      ? d.toLocaleDateString('es-PE', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })
      : 'No registrada';
  }

  private fmtHora(d: Date | null): string {
    return d && !isNaN(d.getTime())
      ? d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: true })
      : '';
  }

  /** Un comprobante de devolución por cilindro; si son varios, van en un solo PDF (una página por cilindro). */
  descargarComprobante(entrada: any | any[]) {
    const lista: any[] = (Array.isArray(entrada) ? entrada : [entrada]).filter(x => !!x);
    if (lista.length === 0) return;
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const M = 14;
    const ANCHO = 210;
    let y = M;

    const asegurarEspacio = (alto: number) => {
      if (y + alto > 280) {
        doc.addPage();
        y = M;
      }
    };

    const p = (n: number) => String(n).padStart(2, '0');
    lista.forEach((c, idx) => {
      if (idx > 0) { doc.addPage(); y = M; }
      const cil = c.cilindro || {};
      const f: Date = c.fechaRecojo;
      const numero = `RC-${f.getFullYear()}${p(f.getMonth() + 1)}${p(f.getDate())}-${p(f.getHours())}${p(f.getMinutes())}${p(f.getSeconds())}`;

      // --- Encabezado ---
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(15);
      doc.text(this.razonSocial, M, y + 5);
      doc.setFontSize(10);
      doc.text(`N° ${numero}`, ANCHO - M, y + 5, { align: 'right' });
      y += 10;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.text(`RUC: ${this.rucProveedor}`, M, y);
      y += 7;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.text('COMPROBANTE DE DEVOLUCIÓN DE CILINDRO', M, y);
      y += 3;
      doc.setDrawColor(13, 148, 136);
      doc.setLineWidth(0.6);
      doc.line(M, y, ANCHO - M, y);
      y += 8;

      const seccion = (titulo: string) => {
        asegurarEspacio(14);
        doc.setFillColor(204, 251, 241);
        doc.rect(M, y - 4.5, ANCHO - M * 2, 7, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text(titulo, M + 2, y);
        y += 7;
      };

      const fila = (etiqueta: string, valor: string) => {
        const lineas: string[] = doc.splitTextToSize(valor || '-', ANCHO - M * 2 - 48);
        asegurarEspacio(lineas.length * 5 + 2);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.5);
        doc.text(`${etiqueta}:`, M + 2, y);
        doc.setFont('helvetica', 'normal');
        doc.text(lineas, M + 50, y);
        y += lineas.length * 5 + 1;
      };

      // --- Datos del recojo ---
      seccion('DATOS DEL RECOJO');
      fila('Fecha de recojo', this.fmtFecha(c.fechaRecojo));
      fila('Hora de recojo', this.fmtHora(c.fechaRecojo));
      fila('Motivo', c.motivo);
      fila('Estado al recoger', c.estado);
      fila('Regresó al almacén', c.almacenDestino || '-');
      fila('Recibido a nombre de', this.razonSocial);
      fila('Registrado por', c.usuario || 'Usuario no identificado');
      y += 3;

      // --- Cliente que devuelve ---
      seccion('CLIENTE QUE DEVUELVE');
      fila('Cliente / Empresa', String(c.cliente?.nombre || '-').toUpperCase());
      if (c.cliente?.documento) fila('Documento', c.cliente.documento);
      fila('Dirección / Ubicación', c.cliente?.direccion || 'No registrada');
      y += 3;

      // --- Recorrido del cilindro ---
      seccion('RECORRIDO DEL CILINDRO');
      fila('Salió el', c.fechaSalida ? `${this.fmtFecha(c.fechaSalida)} · ${this.fmtHora(c.fechaSalida)}` : 'No registrada');
      fila('Salió del almacén', c.almacenOrigen || 'No especificado');
      fila('Devuelto el', `${this.fmtFecha(c.fechaRecojo)} · ${this.fmtHora(c.fechaRecojo)}`);
      if (c.fechaSalida && !isNaN(c.fechaSalida.getTime())) {
        const dias = Math.max(0, Math.floor((c.fechaRecojo.getTime() - c.fechaSalida.getTime()) / 86400000));
        fila('Tiempo fuera', `${dias} día(s)`);
      }
      y += 3;

      // --- Características del cilindro ---
      seccion('CARACTERÍSTICAS DEL CILINDRO');
      const capacidad = this.capacidadTexto(cil) || '-';

      fila('N° de serie', String(cil.numero_serie || '-'));
      fila('Tipo de gas', String(cil.tipo_gas || '-').toUpperCase());
      fila('Marca', cil.marca || '-');
      fila('Año de fabricación', cil.anio_fabricacion || '-');
      fila('Capacidad', capacidad);
      if (cil.litros) fila('Litros', `${cil.litros} L`);
      fila('Unidad de medida', cil.unidad_medida || '-');
      fila('Peso', cil.peso ? `${cil.peso} kg` : '-');
      fila('Diámetro', cil.ancho_diametro ? `${cil.ancho_diametro} cm` : '-');
      fila('Altura', cil.largo_altura ? `${cil.largo_altura} cm` : '-');
      fila('Color', cil.color || '-');
      fila('Prueba hidrostática (PH)', cil.ph || '-');
      fila('Procedencia', cil.procedencia || '-');

      // --- Observaciones ---
      if (c.observaciones) {
        y += 3;
        seccion('OBSERVACIONES');
        fila('Detalle', c.observaciones);
      }

      // --- Firmas ---
      asegurarEspacio(40);
      y += 22;
      if (c.firmaCliente) doc.addImage(c.firmaCliente, 'PNG', M + 42 - 30, y - 24, 60, 24);
      if (c.firmaUsuario) doc.addImage(c.firmaUsuario, 'PNG', ANCHO - M - 42 - 30, y - 24, 60, 24);
      doc.setDrawColor(100, 116, 139);
      doc.setLineWidth(0.3);
      doc.line(M + 6, y, M + 78, y);
      doc.line(ANCHO - M - 78, y, ANCHO - M - 6, y);
      y += 5;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text('ENTREGADO POR (CLIENTE)', M + 42, y, { align: 'center' });
      doc.text('RECIBIDO POR', ANCHO - M - 42, y, { align: 'center' });
      y += 5;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.text('Nombre, DNI y firma', M + 42, y, { align: 'center' });
      doc.text(c.usuario || this.razonSocial, ANCHO - M - 42, y, { align: 'center' });

    });

    const nombre = lista.length === 1
      ? String(lista[0].cilindro?.numero_serie || 'cilindro').replace(/[^a-zA-Z0-9_-]/g, '_')
      : `${lista.length}_cilindros`;
    this.archivos.exportarPdf(doc, `comprobante_devolucion_${nombre}.pdf`);
  }

  // ===== ORDEN DE SERVICIO =====

  alternarServicio(sv: { marcado: boolean; costo: any; marca: string }, marcado: boolean) {
    sv.marcado = marcado;
    if (!marcado) {
      sv.costo = null;
      sv.marca = '';
    }
  }

  private fmtMonto(n: any): string {
    return `S/ ${Number(n || 0).toFixed(2)}`;
  }

  /** Reúne los datos de la orden de servicio ANTES de limpiar el formulario. */
  private async armarOrdenServicio(it: ItemRecojo, fecha: Date, comprobante: any): Promise<any> {
    const cil = it.ficha || {};
    const est: EstadoCilindro | undefined = cil._est;

    // Contacto del cliente, para enviarle la orden por WhatsApp o correo
    let telefono = '';
    let email = '';
    if (est?.clienteId) {
      try {
        const { data } = await this.supabase.supabase
          .from('clientes')
          .select('*')
          .eq('id', est.clienteId)
          .maybeSingle();
        telefono = this.normalizarTelefonoPeru(String(data?.telefono || data?.celular || data?.whatsapp || ''));
        email = String(data?.email || data?.correo || '').trim();
      } catch (err) {
        console.warn('No se pudo leer el contacto del cliente para la orden de servicio:', err);
      }
    }

    // Si el cliente devuelve lo que le prestaron (estado "Devolucion") no lleva servicios ni orden de servicio
    const sinOrden = it.estado === 'Devolucion';
    const servicios = sinOrden ? [] : this.serviciosDeFila(it);

    const pago = await this.buscarPagoSaldo(
      normalizarSerie(String(cil.numero_serie).trim()), fecha.getTime());

    return {
      id: null as number | null,
      sinOrden,
      pago,
      fecha,
      sucursal: this.obtenerNombreAlmacenDestino() || '-',
      cliente: it.cliente.trim(),
      serie: String(cil.numero_serie).trim(),
      servicios,
      total: servicios.reduce((t, sv) => t + sv.costo, 0),
      estadoCilindro: it.estado,
      observaciones: (this.recojo.observaciones || '').trim(),
      cilindro: { ...cil, _est: undefined, _prestamo: undefined },
      telefono,
      email,
      usuario: comprobante?.usuario || '',
      clienteDocumento: comprobante?.cliente?.documento || '',
      firmaUsuario: null as string | null,
      firma: null as string | null
    };
  }

  /** Guarda en `ordenes_servicio` la fila de DEVOLUCIÓN (sin servicios ni costo) que lleva las firmas. */
  private async guardarDevolucionFirmada(orden: any): Promise<number | null> {
    try {
      const userRes = await this.supabase.supabase.auth.getUser();
      const { data, error } = await this.supabase.supabase
        .from('ordenes_servicio')
        .insert([{
          numero_serie: orden.serie,
          cliente: orden.cliente,
          sucursal: orden.sucursal,
          servicios: [],
          costo_total: 0,
          estado: 'DEVOLUCION',
          usuario_id: userRes?.data?.user?.id || null
        }])
        .select('id')
        .single();
      if (error) throw error;
      return data?.id ?? null;
    } catch (err) {
      console.warn('No se pudieron guardar las firmas de la devolución:', err);
      return null;
    }
  }

  /** Guarda la orden en `ordenes_servicio`. Si falla, el recojo igual queda bien guardado. */
  private async guardarOrdenServicio(orden: any): Promise<number | null> {
    try {
      const userRes = await this.supabase.supabase.auth.getUser();
      const { data, error } = await this.supabase.supabase
        .from('ordenes_servicio')
        .insert([{
          numero_serie: orden.serie,
          cliente: orden.cliente,
          sucursal: orden.sucursal,
          servicios: orden.servicios,
          costo_total: orden.total,
          estado: 'PENDIENTE',
          usuario_id: userRes?.data?.user?.id || null
        }])
        .select('id')
        .single();

      if (error) throw error;
      return data?.id ?? null;
    } catch (err) {
      console.error('El recojo se guardó, pero no se pudo guardar la orden de servicio:', err);
      this.mostrarToast('Recojo guardado, pero no se pudo guardar la orden de servicio.', 'warning');
      return null;
    }
  }

  private async guardarFirmaOrden(ordenId: number, firma: string) {
    try {
      const { error } = await this.supabase.supabase
        .from('ordenes_servicio')
        .update({ firma_cliente: firma, firmado_en: new Date().toISOString() })
        .eq('id', ordenId);
      if (error) throw error;
    } catch (err) {
      console.error('No se pudo guardar la firma del cliente:', err);
      this.mostrarToast('No se pudo guardar la firma del cliente en el sistema.', 'warning');
    }
  }

  /** Guarda la firma de quien recoge (usuario) en la orden. Va aparte de la del cliente: si la columna no existe, solo avisa. */
  private async guardarFirmaUsuarioOrden(ordenId: number, firma: string) {
    try {
      const { error } = await this.supabase.supabase
        .from('ordenes_servicio')
        .update({ firma_usuario: firma })
        .eq('id', ordenId);
      if (error) throw error;
    } catch (err) {
      console.error('No se pudo guardar la firma de quien recoge:', err);
      this.mostrarToast('No se pudo guardar la firma de quien recoge en el sistema.', 'warning');
    }
  }

  // ===== FIRMA DEL CLIENTE EN PANTALLA =====

  // Mientras el modal de firma se está cerrando (animación), la siguiente firma debe esperar;
  // si no, el cierre del modal anterior cancelaba la segunda firma.
  private esperandoCierreModal: Promise<void> | null = null;
  private terminarEsperaCierre: (() => void) | null = null;

  async pedirFirmaCliente(orden: any): Promise<string | null> {
    if (this.esperandoCierreModal) {
      // Tope de seguridad por si el evento de cierre nunca llega
      await Promise.race([
        this.esperandoCierreModal,
        new Promise<void>(res => setTimeout(res, 1000))
      ]);
      this.esperandoCierreModal = null;
      this.terminarEsperaCierre = null;
    }

    this.ordenPorFirmar = orden;
    this.hayFirma = false;
    return new Promise<string | null>(resolve => {
      this.resolverFirma = resolve;
      this.modalFirmaAbierta = true;
      this.cdRef.detectChanges();
    });
  }

  /**
   * Pide las DOS firmas del recojo ANTES de registrarlo, una después de otra:
   *   1) quien RECOGE (el usuario que registra el recojo)
   *   2) el CLIENTE (o proveedor) que entrega los cilindros
   * Ambas son obligatorias: si se cancela cualquiera devuelve null y el recojo no se registra.
   */
  private async pedirFirmasRecojo(
    base: any,
    etiquetaCliente: string,
    nombreUsuario: string,
    firmaUsuarioPrevia: string | null = null
  ): Promise<{ usuario: string; cliente: string } | null> {
    // Si ya firmó quien recoge (otro cliente del mismo recojo), no se le vuelve a pedir
    const usuario = firmaUsuarioPrevia || await this.pedirFirmaCliente({
      ...base,
      titulo: 'Firma de quien recoge',
      intro: 'Quien recoge los cilindros firma en la pantalla antes de registrar el recojo (paso 1 de 2).',
      etiqueta: 'Recogido por',
      nombreFirmante: nombreUsuario || 'Usuario'
    });
    if (!usuario) return null;

    const cliente = await this.pedirFirmaCliente({
      ...base,
      titulo: `Firma del ${etiquetaCliente.toLowerCase()}`,
      intro: base.sinOrden
        ? `El ${etiquetaCliente.toLowerCase()} confirma la entrega de los cilindros firmando en la pantalla (paso 2 de 2). Al confirmar se registra el recojo.`
        : `El ${etiquetaCliente.toLowerCase()} confirma el recojo y el servicio firmando en la pantalla (paso 2 de 2). Al confirmar se registra el recojo.`,
      etiqueta: etiquetaCliente,
      nombreFirmante: base.cliente
    });
    if (!cliente) return null;

    return { usuario, cliente };
  }

  prepararCanvasFirma() {
    this.canvasFirma = document.getElementById('canvasFirma') as HTMLCanvasElement | null;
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
    // Cierre provocado por el código (confirmar): solo avisa que ya terminó de cerrarse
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

  // ===== ORDEN DE SERVICIO: PDF, WHATSAPP Y CORREO =====

  private mensajeOrdenServicio(o: any): string {
    const lineas = o.servicios.map((sv: any) =>
      `   - ${sv.nombre}${sv.detalle ? ' (' + sv.detalle + ')' : ''}: ${this.fmtMonto(sv.costo)}`
    );
    return [
      `${this.tituloDoc(o)} - ${this.razonSocial}`,
      `Fecha: ${o.fecha.toLocaleDateString('es-PE')} ${this.fmtHora(o.fecha)}`,
      `Sucursal: ${o.sucursal}`,
      `Cliente: ${String(o.cliente || '').toUpperCase()}`,
      `Nro. Serie: ${o.serie}`,
      `Motivo del servicio:`,
      ...lineas,
      `Costo total: ${this.fmtMonto(o.total)}`
    ].join('\n');
  }

  enviarOrdenWhatsapp(o: any) {
    if (!o) return;
    // Sin teléfono registrado, WhatsApp deja elegir a quién enviarlo
    this.archivos.enviarWhatsapp(o.telefono, this.mensajeOrdenServicio(o));
  }

  enviarOrdenCorreo(o: any) {
    if (!o) return;
    const asunto = encodeURIComponent(`${this.tituloDoc(o, false)} ${o.serie} - ${this.razonSocial}`);
    const cuerpo = encodeURIComponent(this.mensajeOrdenServicio(o));
    this.archivos.abrirEnlace(`mailto:${o.email || ''}?subject=${asunto}&body=${cuerpo}`);
  }

  /** Una sola orden con todos los cilindros (una fila por serie) para sacar un único PDF. */
  private ordenConLista(ordenes: any[]): any {
    if (ordenes.length === 1) return ordenes[0];
    return {
      ...ordenes[0],
      lista: ordenes,
      tipoDoc: ordenes.every(x => x.tipoDoc === 'DEVOLUCION') ? 'DEVOLUCION' : 'ORDEN_SERVICIO',
      serie: ordenes.map(x => x.serie).join(', '),
      total: ordenes.reduce((t, x) => t + x.total, 0),
      firmaUsuario: ordenes.find(x => x.firmaUsuario)?.firmaUsuario ?? null,
      firma: ordenes.find(x => x.firma)?.firma ?? null,
      clienteDocumento: ordenes.find(x => x.clienteDocumento)?.clienteDocumento ?? ''
    };
  }

  descargarOrdenServicio(o: any) {
    const doc = this.construirPdfOrden(o);
    if (!doc) return;
    const nombre = o.lista
      ? `${o.lista.length}_cilindros`
      : String(o.serie || 'cilindro').replace(/[^a-zA-Z0-9_-]/g, '_');
    this.archivos.exportarPdf(doc, `${o.tipoDoc === 'DEVOLUCION' ? 'devolucion' : 'orden_servicio'}_${nombre}.pdf`);
  }

  /**
   * Desde el historial: reconstruye la orden de servicio de un recojo (la busca en
   * `ordenes_servicio` por serie y por cercanía a la fecha del recojo) y la muestra
   * en una vista previa para poder imprimirla o descargarla.
   */
  /** Reconstruye la orden guardada de UN recojo del historial. Devuelve null si ese recojo no tiene orden. */
  private async armarOrdenHistorial(r: any): Promise<any | null> {
    const fechaRecojo = new Date(r.fecha_recojo);
    const { data, error } = await this.supabase.supabase
      .from('ordenes_servicio')
      .select('*')
      .ilike('numero_serie', this.escaparIlike(String(r.codigo_qr || '').trim()));

    if (error) throw error;

    // La orden se guarda segundos después del recojo: se toma la más cercana (máx. 1 hora)
    const distancia = (ord: any) => Math.abs(new Date(ord.created_at).getTime() - fechaRecojo.getTime());
    const cercanas = (data || []).filter((ord: any) => distancia(ord) <= 3600000);
    if (cercanas.length === 0) return null;
    const ord = cercanas.reduce((a: any, b: any) => (distancia(b) < distancia(a) ? b : a));

    const serie = normalizarSerie(r.codigo_qr);
    const inventario = (await this.buscarInventarioPorSeries([serie])).get(serie) || {};

    const servicios = Array.isArray(ord.servicios) ? ord.servicios : [];

    // Documento del cliente (para las firmas); si no se encuentra, la orden sale sin él
    let clienteDocumento = '';
    try {
      const nombreCli = String(ord.cliente || r.cliente || '').trim();
      if (nombreCli) {
        const { data: cli } = await this.supabase.supabase
          .from('clientes')
          .select('tipo_documento, num_documento')
          .ilike('nombre_razon_social', this.escaparIlike(nombreCli))
          .limit(1)
          .maybeSingle();
        if (cli?.num_documento) clienteDocumento = `${cli.tipo_documento || 'DOC'}: ${cli.num_documento}`;
      }
    } catch { /* la orden sale sin documento */ }

    const pago = await this.buscarPagoSaldo(serie, fechaRecojo.getTime());

    // Tipo de documento: cilindro de ELECTRAMETAL (préstamo a cliente o enviado a proveedor) = DEVOLUCIÓN;
    // solo el cilindro propiedad del cliente es ORDEN DE SERVICIO
    const deProveedor = String(r.observaciones || '').startsWith('Recojo de proveedor');
    const dueno = deProveedor ? { deElectrametal: true } : await this.propiedadDelCilindro(inventario);
    const tipoDoc = dueno.deElectrametal ? 'DEVOLUCION' : 'ORDEN_SERVICIO';

    return {
      id: ord.id,
      tipoDoc,
      pago,
      fecha: fechaRecojo,
      sucursal: ord.sucursal || r._almacen || '-',
      cliente: ord.cliente || r.cliente || '',
      serie: ord.numero_serie || r.codigo_qr,
      servicios,
      total: Number(ord.costo_total) || servicios.reduce((t: number, sv: any) => t + (Number(sv.costo) || 0), 0),
      estadoCilindro: r.estado,
      observaciones: (r.observaciones || '').trim(),
      cilindro: inventario,
      usuario: ord.usuario_id ? await this.nombreUsuarioPorId(ord.usuario_id) : '',
      clienteDocumento,
      firmaUsuario: ord.firma_usuario || null,
      firma: ord.firma_cliente || null
    };
  }

  /**
   * Documento de DEVOLUCIÓN de un recojo de proveedor (todos los cilindros recogidos juntos, llenos o vacíos).
   * Sin costos: es la constancia de lo que devolvió el proveedor. Las firmas salen de `ordenes_servicio`.
   */
  private async armarDevolucionProveedor(miembros: any[], rol: 'PROVEEDOR' | 'CLIENTE' = 'PROVEEDOR'): Promise<any> {
    const r0 = miembros[0];
    const cliente = String(r0.cliente || '').trim();
    const inventario = await this.buscarInventarioPorSeries(miembros.map(m => normalizarSerie(m.codigo_qr)));

    let firmaUsuario: string | null = null;
    let firma: string | null = null;
    let usuario = '';
    let docCliente = '';
    for (const m of miembros) {
      try {
        const ord = await this.armarOrdenHistorial(m);
        if (ord) {
          firmaUsuario = ord.firmaUsuario || null;
          firma = ord.firma || null;
          usuario = String(ord.usuario || '');
          docCliente = String(ord.clienteDocumento || '');
          break;
        }
      } catch { /* se sigue sin firmas */ }
    }

    // Devolución del cliente sin fila guardada (recojos anteriores): su documento se busca por el nombre
    if (rol === 'CLIENTE' && !docCliente && cliente) {
      try {
        const { data: cli } = await this.supabase.supabase
          .from('clientes')
          .select('tipo_documento, num_documento')
          .ilike('nombre_razon_social', this.escaparIlike(cliente))
          .limit(1)
          .maybeSingle();
        if (cli?.num_documento) docCliente = `${cli.tipo_documento || 'DOC'}: ${cli.num_documento}`;
      } catch { /* sale sin documento */ }
    }

    const prov = (this.listaProveedores || []).find((p: any) =>
      String(p.razon_social || '').trim().toUpperCase() === cliente.toUpperCase());

    const filas = miembros.map(m => ({
      serie: m.codigo_qr,
      cilindro: inventario.get(normalizarSerie(m.codigo_qr)) || {},
      estadoCilindro: m.estado === 'Devolucion' ? 'Devolución' : m.estado,
      servicios: [{ nombre: String(m.motivo || '-'), detalle: '', costo: 0 }]
    }));

    return {
      id: null,
      tipoDoc: 'DEVOLUCION',
      sinCosto: true,
      rolEntrega: rol,
      fecha: new Date(r0.fecha_recojo),
      sucursal: r0._almacen || '-',
      cliente,
      serie: filas.length > 1 ? filas.map(f => f.serie).join(', ') : filas[0].serie,
      servicios: filas[0].servicios,
      total: 0,
      estadoCilindro: filas[0].estadoCilindro,
      observaciones: '',
      cilindro: filas[0].cilindro,
      lista: filas,
      usuario,
      clienteDocumento: rol === 'PROVEEDOR' ? (prov?.ruc ? `RUC: ${prov.ruc}` : '') : docCliente,
      firmaUsuario,
      firma
    };
  }

  async verOrdenDeRecojo(r: any, event?: Event) {
    event?.stopPropagation();
    if (!r || r._cargandoOrden) return;

    r._cargandoOrden = true;
    this.cdRef.detectChanges();

    try {
      // Si se recogieron varios cilindros juntos, se abre UNA sola orden con todos (cada uno con su propio servicio y costo)
      const miembros = r._claveGrupo
        ? this.recojosDelDia.filter(x => x._claveGrupo === r._claveGrupo)
        : [r];

      // Recojo de proveedor: documento de DEVOLUCIÓN con todos sus cilindros (llenos y vacíos)
      if (this.esRecojoProveedor(r)) {
        this.abrirVisorPdf(await this.armarDevolucionProveedor(miembros));
        return;
      }

      // Devolución del cliente (cilindros de ELECTRAMETAL): documento de DEVOLUCIÓN con sus firmas
      if (miembros.every(m => m.estado === 'Devolucion')) {
        this.abrirVisorPdf(await this.armarDevolucionProveedor(miembros, 'CLIENTE'));
        return;
      }

      const ordenes: any[] = [];
      for (const m of miembros) {
        if (this.sinOrdenServicio(m)) continue;
        const o = await this.armarOrdenHistorial(m);
        if (o) ordenes.push(o);
      }

      // Cilindros devueltos (sin servicio) del mismo recojo: salen en la misma hoja, con costo 0
      const devueltos = miembros.filter(m => this.sinOrdenServicio(m));
      if (ordenes.length > 0 && devueltos.length > 0) {
        const inv = await this.buscarInventarioPorSeries(devueltos.map(m => normalizarSerie(m.codigo_qr)));
        for (const m of devueltos) {
          ordenes.push({
            serie: m.codigo_qr,
            cilindro: inv.get(normalizarSerie(m.codigo_qr)) || {},
            estadoCilindro: 'Devolución',
            servicios: [{ nombre: String(m.motivo || 'Devolución'), detalle: '', costo: 0 }],
            total: 0
          });
        }
      }

      if (ordenes.length === 0) {
        this.mostrarToast('Este recojo no tiene una orden de servicio guardada.', 'warning');
        return;
      }

      this.abrirVisorPdf(this.ordenConLista(ordenes));
    } catch (err: any) {
      console.error('Error al cargar la orden de servicio del recojo:', err);
      this.mostrarToast('No se pudo cargar la orden de servicio: ' + (err?.message || ''), 'danger');
    } finally {
      r._cargandoOrden = false;
      this.cdRef.detectChanges();
    }
  }

  private abrirVisorPdf(orden: any) {
    const doc = this.construirPdfOrden(orden);
    if (!doc) return;

    if (this.pdfBlobUrl) URL.revokeObjectURL(this.pdfBlobUrl);
    // El visor usa data-URI (más compatible que blob:); el blob sirve para abrirlo en otra pestaña
    this.pdfBlobUrl = URL.createObjectURL(doc.output('blob'));
    this.pdfUrl = this.sanitizer.bypassSecurityTrustResourceUrl(doc.output('datauristring'));
    this.ordenPdfActual = orden;
    this.armarVistaOrden(orden);
    this.modalPdfAbierto = true;
    this.cdRef.detectChanges();
  }

  /** Prepara los textos de la orden para mostrarla en pantalla (celular), con las mismas firmas del PDF. */
  private armarVistaOrden(o: any) {
    const filasOrden: any[] = Array.isArray(o.lista) && o.lista.length > 1 ? o.lista : [o];
    this.ordenVista = o;
    this.vistaFecha = `${o.fecha.toLocaleDateString('es-PE')} ${this.fmtHora(o.fecha)}`;
    const serviciosVista = (f: any) => (f.servicios || []).map((sv: any) => ({
      nombre: sv.nombre + (sv.detalle ? ` (${sv.detalle})` : ''),
      costo: this.fmtMonto(sv.costo)
    }));
    this.vistaServicios = serviciosVista(o);

    // Datos generales arriba (una sola vez) y UNA tabla con todos los cilindros
    this.vistaFilas = [
      { t: 'Sucursal', v: String(o.sucursal || '-') },
      { t: o.rolEntrega === 'PROVEEDOR' ? 'Proveedor' : 'Cliente', v: String(o.cliente || '-').toUpperCase() },
      ...(o.usuario ? [{ t: 'Registrado por', v: String(o.usuario) }] : [])
    ];
    this.vistaOrdenes = filasOrden.map(f => ({
      serie: f.serie || '-',
      gas: String(f.cilindro?.tipo_gas || '-').toUpperCase(),
      capacidad: this.capacidadTexto(f.cilindro || {}) || '-',
      estado: String(f.estadoCilindro || '-'),
      servicios: serviciosVista(f)
    }));
    this.vistaTotal = this.fmtMonto(o.total);

    // El pago del saldo es de toda la salida: se muestra una sola vez
    const pagoVista = filasOrden.find(f => f.pago)?.pago;
    this.vistaPagoFilas = pagoVista ? [
      { t: 'Medio de pago', v: String(pagoVista.medio || '-').toUpperCase() },
      { t: 'Saldo pagado', v: pagoVista.saldoPagado },
      { t: 'Fecha de pago', v: pagoVista.fecha },
      ...(pagoVista.total ? [{ t: 'Total préstamo', v: pagoVista.total }] : [])
    ] : [];
  }

  cerrarVisorPdf() {
    this.modalPdfAbierto = false;
    this.pdfUrl = null;
    if (this.pdfBlobUrl) URL.revokeObjectURL(this.pdfBlobUrl);
    this.pdfBlobUrl = null;
    this.ordenPdfActual = null;
    this.ordenVista = null;
  }

  /** Abre el PDF en otra pestaña: el visor del navegador permite verlo e imprimirlo desde ahí. */
  abrirPdfNuevaPestana() {
    // En el celular no existen las pestañas nuevas: se abre el menú de Android (visor de PDF, imprimir, compartir)
    if (this.archivos.esCelular) {
      const doc = this.construirPdfOrden(this.ordenPdfActual);
      if (doc) {
        const nombre = this.ordenPdfActual?.lista
          ? `${this.ordenPdfActual.lista.length}_cilindros`
          : String(this.ordenPdfActual?.serie || 'cilindro').replace(/[^a-zA-Z0-9_-]/g, '_');
        this.archivos.imprimirPdf(doc, `${this.ordenPdfActual?.tipoDoc === 'DEVOLUCION' ? 'devolucion' : 'orden_servicio'}_${nombre}.pdf`);
      }
      return;
    }
    if (this.pdfBlobUrl) window.open(this.pdfBlobUrl, '_blank');
  }

  imprimirPdfVisor() {
    if (!this.pdfInlineSoportado) {
      this.abrirPdfNuevaPestana();
      return;
    }
    const visor = document.getElementById('iframePdfOrden') as HTMLIFrameElement | null;
    try {
      visor?.contentWindow?.focus();
      visor?.contentWindow?.print();
    } catch {
      // Si el visor no deja imprimir directo, se abre el PDF en otra pestaña para imprimirlo desde ahí
      this.abrirPdfNuevaPestana();
    }
  }

  descargarPdfVisor() {
    this.descargarOrdenServicio(this.ordenPdfActual);
  }

  private construirPdfOrden(o: any): jsPDF | null {
    if (!o) return null;
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const M = 14;
    const ANCHO = 210;
    const W = ANCHO - M * 2;          // 182 mm útiles
    const PAD = 3;
    const LH = 4.6;
    let y = M;

    const asegurarEspacio = (alto: number) => {
      if (y + alto > 280) {
        doc.addPage();
        y = M;
      }
    };

    // Un solo documento para uno o varios cilindros: una fila por cilindro
    const filasOrden: any[] = Array.isArray(o.lista) && o.lista.length > 1 ? o.lista : [o];

    // --- Encabezado: logo + empresa a la izquierda, fecha a la derecha ---
    let xTexto = M;
    const logo = this.logoPdf;
    if (logo) {
      const proporcion = logo.w / logo.h;
      let altoLogo = 14;
      let anchoLogo = altoLogo * proporcion;
      if (anchoLogo > 34) {
        anchoLogo = 34;
        altoLogo = anchoLogo / proporcion;
      }
      try {
        doc.addImage(logo.data, 'PNG', M, y - 1, anchoLogo, altoLogo);
        xTexto = M + anchoLogo + 4;
      } catch { /* sin logo */ }
    }
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text(this.razonSocial, xTexto, y + 5);
    doc.setFontSize(9.5);
    doc.text(`Fecha: ${o.fecha.toLocaleDateString('es-PE')} ${this.fmtHora(o.fecha)}`, ANCHO - M, y + 5, { align: 'right' });
    y += 10;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);
    doc.text(`RUC: ${this.rucProveedor}`, xTexto, y);
    doc.setTextColor(15, 23, 42);
    y += xTexto > M ? 10 : 7;

    // --- Título con barra turquesa ---
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text(this.tituloDoc(o), M, y);
    y += 3;
    doc.setDrawColor(13, 148, 136);
    doc.setLineWidth(0.8);
    doc.line(M, y, ANCHO - M, y);
    y += 7;

    // --- Datos generales (se escriben una sola vez, fuera de la tabla) ---
    const etiquetaValor = (etiqueta: string, valor: string, x: number, ancho: number, yy: number): number => {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(etiqueta.toUpperCase(), x, yy);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(15, 23, 42);
      const lineas: string[] = doc.splitTextToSize(valor || '-', ancho);
      doc.text(lineas, x, yy + 4.6);
      return lineas.length;
    };
    const colAncho = W / 2 - 8;
    const xDer = M + W / 2 + 2;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    const nCliente = (doc.splitTextToSize(String(o.cliente || '-').toUpperCase(), colAncho) as string[]).length;
    const altoCaja = 8 + Math.max(1, nCliente) * 4.6 + 6 + 8;
    asegurarEspacio(altoCaja + 10);
    doc.setFillColor(240, 253, 250);
    doc.setDrawColor(153, 246, 228);
    doc.setLineWidth(0.3);
    doc.roundedRect(M, y - 3, W, altoCaja, 2, 2, 'FD');
    const yCaja = y + 2;
    etiquetaValor(o.rolEntrega === 'PROVEEDOR' ? 'Proveedor' : 'Cliente', String(o.cliente || '-').toUpperCase(), M + 4, colAncho, yCaja);
    etiquetaValor('Sucursal', String(o.sucursal || '-'), xDer, colAncho, yCaja);
    const yFila2 = yCaja + 4.6 * Math.max(1, nCliente) + 7;
    etiquetaValor('Registrado por', String(o.usuario || '-'), M + 4, colAncho, yFila2);
    etiquetaValor(o.rolEntrega === 'PROVEEDOR' ? 'Documento del proveedor' : 'Documento del cliente', String(o.clienteDocumento || '-'), xDer, colAncho, yFila2);
    y += altoCaja + 6;
    doc.setTextColor(15, 23, 42);

    // --- UNA sola tabla: serie, gas, capacidad, estado, motivo y costo ---
    const cols = [
      { t: 'N° de serie', w: 36 },
      { t: 'Tipo de gas', w: 26 },
      { t: 'Capacidad', w: 22 },
      { t: 'Estado al recoger', w: 26 },
      { t: 'Motivo del servicio', w: 48 },
      { t: 'Costo', w: 24 }
    ];
    // Devolución sin costos: el motivo ocupa el lugar de la columna de costo
    const conCosto = !o.sinCosto;
    if (!conCosto) {
      cols[4].w += cols[5].w;
      cols[4].t = 'Motivo';
      cols.pop();
    }
    // La serie siempre sale completa: si es larga, se le quita ancho al motivo
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    const anchoSerie = Math.max(...filasOrden.map(f => doc.getTextWidth(String(f.serie || '-')))) + PAD * 2 + 1.5;
    if (anchoSerie > cols[0].w) {
      const extra = Math.min(anchoSerie - cols[0].w, cols[4].w - 34);
      cols[0].w += extra;
      cols[4].w -= extra;
    }

    const altoEnc = 8;
    const dibujarEncabezado = () => {
      doc.setDrawColor(13, 148, 136);
      doc.setLineWidth(0.3);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      let x = M;
      cols.forEach((c, i) => {
        doc.setFillColor(13, 148, 136);
        doc.rect(x, y, c.w, altoEnc, 'FD');
        doc.setTextColor(255, 255, 255);
        doc.text(c.t, i === 5 ? x + c.w - PAD : x + PAD, y + 5.2, { align: i === 5 ? 'right' : 'left' });
        x += c.w;
      });
      doc.setTextColor(15, 23, 42);
      y += altoEnc;
    };

    asegurarEspacio(altoEnc + 14);
    dibujarEncabezado();

    doc.setFontSize(9);
    filasOrden.forEach((f, idx) => {
      const cil = f.cilindro || {};
      const servicios: any[] = f.servicios || [];
      const motivoLineas: string[] = [];
      const costoLineas: string[] = [];
      servicios.forEach((sv: any) => {
        const texto = sv.nombre + (sv.detalle ? ` (${sv.detalle})` : '');
        (doc.splitTextToSize(texto, cols[4].w - PAD * 2) as string[]).forEach((ln, i) => {
          motivoLineas.push(ln);
          costoLineas.push(i === 0 ? this.fmtMonto(sv.costo) : '');
        });
      });
      doc.setFont('helvetica', 'bold');
      const serieL: string[] = doc.splitTextToSize(String(f.serie || cil.numero_serie || '-'), cols[0].w - PAD * 2);
      doc.setFont('helvetica', 'normal');
      const celdas: string[][] = [
        serieL,
        doc.splitTextToSize(String(cil.tipo_gas || '-').toUpperCase(), cols[1].w - PAD * 2),
        doc.splitTextToSize(this.capacidadTexto(cil) || '-', cols[2].w - PAD * 2),
        doc.splitTextToSize(String(f.estadoCilindro || '-'), cols[3].w - PAD * 2),
        motivoLineas,
        costoLineas
      ];
      const alto = Math.max(...celdas.map(c => c.length), 1) * LH + PAD * 2 - 1;

      if (y + alto > 280) {
        doc.addPage();
        y = M;
        dibujarEncabezado();
      }

      let x = M;
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.25);
      cols.forEach((c, i) => {
        if (idx % 2 === 1) doc.setFillColor(240, 253, 250); else doc.setFillColor(255, 255, 255);
        doc.rect(x, y, c.w, alto, 'FD');
        doc.setFont('helvetica', i === 0 || i === 5 ? 'bold' : 'normal');
        doc.setFontSize(9);
        doc.setTextColor(15, 23, 42);
        if (i === 5) doc.text(celdas[i], x + c.w - PAD, y + PAD + 2.2, { align: 'right' });
        else doc.text(celdas[i], x + PAD, y + PAD + 2.2);
        x += c.w;
      });
      y += alto;
    });

    // --- Total ---
    if (!conCosto) y += 6;
    if (conCosto) {
    y += 5;
    asegurarEspacio(14);
    const anchoTotal = 62;
    doc.setFillColor(204, 251, 241);
    doc.setDrawColor(13, 148, 136);
    doc.setLineWidth(0.4);
    doc.roundedRect(ANCHO - M - anchoTotal, y - 5, anchoTotal, 9, 1.5, 1.5, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 118, 110);
    doc.text('COSTO TOTAL:', ANCHO - M - anchoTotal + 4, y + 1);
    doc.text(this.fmtMonto(o.total), ANCHO - M - 4, y + 1, { align: 'right' });
    doc.setTextColor(15, 23, 42);
    y += 12;
    }

    // --- Pago del saldo (solo si se canceló al recoger) ---
    const pagoUnico = filasOrden.find(f => f.pago)?.pago;
    if (pagoUnico) {
      asegurarEspacio(26);
      doc.setFillColor(204, 251, 241);
      doc.rect(M, y - 4.5, W, 7, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.text('PAGO DEL SALDO', M + 2, y);
      y += 7;
      const filaDoble = (e1: string, v1: string, e2: string, v2: string) => {
        doc.setFontSize(9.5);
        doc.setFont('helvetica', 'bold');
        doc.text(`${e1}:`, M + 2, y);
        doc.text(`${e2}:`, M + 98, y);
        doc.setFont('helvetica', 'normal');
        doc.text(String(v1 || '-'), M + 38, y);
        doc.text(String(v2 || '-'), M + 138, y);
        y += 6;
      };
      filaDoble('Medio de pago', String(pagoUnico.medio || '-').toUpperCase(), 'Saldo pagado', pagoUnico.saldoPagado);
      filaDoble('Fecha de pago', pagoUnico.fecha, 'Total préstamo', pagoUnico.total);
    }

    // --- Firmas: quien recoge y el cliente ---
    asegurarEspacio(52);
    y += 8;
    if (o.firmaUsuario) doc.addImage(o.firmaUsuario, 'PNG', M + 42 - 35, y, 70, 28);
    if (o.firma) doc.addImage(o.firma, 'PNG', ANCHO - M - 42 - 35, y, 70, 28);
    y += 30;
    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.3);
    doc.line(M + 6, y, M + 78, y);
    doc.line(ANCHO - M - 78, y, ANCHO - M - 6, y);
    y += 5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('RECOGIDO POR', M + 42, y, { align: 'center' });
    doc.text(`ENTREGADO POR (${o.rolEntrega || 'CLIENTE'})`, ANCHO - M - 42, y, { align: 'center' });
    y += 5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const lineasUsuario: string[] = doc.splitTextToSize(String(o.usuario || ''), 74).slice(0, 2);
    const lineasCliente: string[] = doc.splitTextToSize(String(o.cliente || ''), 74).slice(0, 2);
    doc.text(lineasUsuario, M + 42, y, { align: 'center' });
    doc.text(lineasCliente, ANCHO - M - 42, y, { align: 'center' });
    y += (Math.max(lineasUsuario.length, lineasCliente.length) - 1) * 3.5;
    if (o.clienteDocumento) {
      y += 3.5;
      doc.text(String(o.clienteDocumento), ANCHO - M - 42, y, { align: 'center' });
    }

    return doc;
  }

  resetFormulario() {
    this.recojo = {
      codigo_qr: '',
      observaciones: ''
    };
    this.serviciosRecojo.forEach(sv => { sv.marcado = false; sv.costo = null; sv.marca = ''; });
    this.cilindrosRecojo = [];
    this.almacenDestinoId = null;
    this.metodoIdentificacion = 'manual';
    this.trazaIAActual = null;
  }

  async mostrarToast(mensaje: string, color: string) {
    const toast = await this.toastController.create({
      message: mensaje,
      duration: 3000,
      color: color,
      position: 'bottom'
    });
    await toast.present();
  }
}