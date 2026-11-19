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

  // Cilindro que se está recogiendo (resultado de la búsqueda por serie).
  // Solo se puede guardar si esto está lleno y el cilindro figura como
  // salido (su último movimiento es una salida): ver hayCilindroValido().
  cilindroEncontrado: any = null;

  // A quién / a dónde salió el cilindro en su última salida (cliente, almacén
  // o lugar indicado). Es solo para mostrarlo en pantalla.
  origenEntidadNombre: string = '';

  // --- Picker: cilindros que salieron y aún no se recogen. Se arma con el
  // último movimiento de cada serie en los historiales (ingresos, salidas y
  // recojos), así que aparecen acá todos los que de verdad salieron.
  modalListaAbierto: boolean = false;
  cargandoLista: boolean = false;
  cilindrosEnSalida: any[] = [];
  cilindrosEnSalidaFiltrados: any[] = [];
  terminoBusquedaLista: string = '';

  // Cómo se identificó el cilindro (foto, QR, lista o a mano) y, si fue por
  // foto, la traza de la IA. Se guarda en el reingreso que deja el recojo.
  metodoIdentificacion: 'manual' | 'qr' | 'foto' | 'lista' = 'manual';
  trazaIAActual: TrazaIA | null = null;

  recojo = {
    codigo_qr: '',
    cliente: '',
    estado: 'Vacío',
    motivo: 'Llenado',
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
  vistaTotal: string = '';
  vistaFilas: { t: string; v: string }[] = [];
  private ordenPdfActual: any = null;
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
    addIcons({closeOutline,swapHorizontalOutline,phonePortraitOutline,documentTextOutline,printOutline,openOutline,trashOutline,searchOutline,qrCodeOutline,cameraOutline,timeOutline,personOutline,businessOutline,calendarOutline,cashOutline,cubeOutline,checkmarkDoneOutline,waterOutline,chevronForwardOutline,downloadOutline,alertCircleOutline,checkmarkCircleOutline,listOutline,logoWhatsapp,mailOutline});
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

      const lugarTexto = await this.resolverNombreCliente(estado);
      const codigo = this.codigoProductoDe(inv);
      this.filasProveedor = [...this.filasProveedor, {
        serie: inv.numero_serie,
        tipo_gas: inv.tipo_gas || '',
        capacidad: this.capacidadTexto(inv),
        codigo,
        estado: 'Lleno',
        condicion: '',
        paraPH: false,
        fechaPH: '',
        marca: inv.marca || '',
        anio: inv.anio_fabricacion ? String(inv.anio_fabricacion) : '',
        phActual: inv.ph ? String(inv.ph) : '',
        fechaSalida: estado.fecha ? new Date(estado.fecha).toLocaleDateString('es-PE') : '',
        lugar: lugarTexto === 'Cliente no especificado' ? '' : lugarTexto,
        servicios: this.serviciosRecojo.map(s => ({ ...s, marcado: false, costo: null, marca: '' })),
        datos: inv
      }];
      this.recojo.codigo_qr = '';

      if (!codigo && this.codigosProducto.length > 0) {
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
  costoFila(f: FilaProveedor): number {
    return f.servicios.filter(s => s.marcado).reduce((t, s) => t + (Number(s.costo) || 0), 0);
  }

  /** Servicios marcados de un cilindro, con el formato de la orden de servicio (o solo "Llenado"). */
  private serviciosDeFila(f: FilaProveedor): { nombre: string; detalle: string; costo: number }[] {
    const marcados = f.servicios.filter(s => s.marcado).map(s => ({
      nombre: s.nombre,
      detalle: s.clave === 'valvula' ? s.marca : '',
      costo: Number(s.costo) || 0
    }));
    return marcados.length > 0 ? marcados : [{ nombre: 'Llenado', detalle: '', costo: 0 }];
  }

  /** Los recojos de proveedor recibidos llenos no tienen orden de servicio (solo los vacíos). */
  sinOrdenServicio(r: any): boolean {
    return String(r?.observaciones || '').startsWith('Recojo de proveedor') && r?.estado === 'Lleno';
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
      message: varias ? `Se generaron ${ordenes.length} órdenes de servicio.` : 'Se generó su orden de servicio.',
      backdropDismiss: false,
      buttons: [
        ...ordenes.map(o => ({
          text: varias ? `Orden ${o.serie} (PDF / imprimir)` : 'Orden de servicio (PDF / imprimir)',
          handler: () => { this.descargarOrdenServicio(o); return false; }
        })),
        {
          text: varias ? 'Enviar órdenes por WhatsApp' : 'Enviar orden por WhatsApp',
          handler: () => { this.enviarOrdenWhatsapp(this.ordenCombinada(ordenes)); return false; }
        },
        {
          text: varias ? 'Enviar órdenes por correo' : 'Enviar orden por correo',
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

    // La firma del proveedor (confirma las órdenes de servicio) se pide ANTES de registrar el recojo.
    // Si se cancela, no se registra nada. Una sola firma vale para todas las órdenes.
    let firmaProveedor: string | null = null;
    let firmaUsuarioRecojo: string | null = null;
    const filasConOrden = this.filasProveedor.filter(f => f.estado === 'Vacío' && !f.paraPH && this.serviciosDeFila(f).length > 0);
    if (filasConOrden.length > 0) {
      const serviciosFirma = filasConOrden.flatMap(f => this.serviciosDeFila(f).map(sv => ({
        nombre: `${f.serie} · ${sv.nombre}`,
        detalle: sv.detalle,
        costo: sv.costo
      })));
      const firmasProv = await this.pedirFirmasRecojo({
        cliente: prov.razon_social,
        serie: filasConOrden.map(f => f.serie).join(', '),
        servicios: serviciosFirma,
        total: serviciosFirma.reduce((tt, sv) => tt + sv.costo, 0)
      }, 'Proveedor', await this.nombreUsuarioActual());
      if (!firmasProv) {
        await this.mostrarAlerta('Falta la firma', 'Sin la firma de quien recoge y del proveedor no se puede registrar el recojo. No se guardó nada.');
        return;
      }
      firmaUsuarioRecojo = firmasProv.usuario;
      firmaProveedor = firmasProv.cliente;
    }

    this.cargando = true;
    this.cdRef.detectChanges();

    const db = this.supabase.supabase;
    const fecha = new Date();
    const omitidos: string[] = [];
    let guardados = 0;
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
        this.filasProveedor = this.filasProveedor.filter(x => x !== f);
      }

      if (guardados > 0) {
        const base = falloDatos
          ? `${guardados} recojo(s) registrado(s), pero no se pudieron guardar el estado / código / fecha de P.H en el cilindro.`
          : `${guardados} cilindro(s) recogido(s) de ${prov.razon_social} y de vuelta en ${this.obtenerNombreAlmacenDestino()}.`;
        const ord = ordenes > 0 ? ` Se crearon ${ordenes} orden(es) de servicio pendiente(s).` : '';
        this.mostrarToast(base + ord + (falloOrden ? ' Alguna orden de servicio no se pudo guardar.' : ''), falloDatos || falloOrden ? 'warning' : 'success');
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
  obtenerNombreAlmacenOrigen(): string {
    const idOrigen = this.cilindroEncontrado?._est?.almacenId;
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

      this.recojosDelDia = filas.map((r: any) => {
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
    } catch (err) {
      if (seq !== this.cargaHistorialSeq) return;
      console.error('Error al cargar el historial de recojos:', err);
      this.recojosDelDia = [];
      this.mostrarToast('No se pudo cargar el historial de recojos.', 'danger');
    } finally {
      if (seq === this.cargaHistorialSeq) {
        this.cargandoHistorial = false;
        this.cdRef.detectChanges();
      }
    }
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

  private async ejecutarEliminarRecojo(r: any) {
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

      this.mostrarToast(
        `Recojo eliminado. El cilindro ${r.codigo_qr} vuelve a figurar como salido` +
        (deudaRestaurada ? ' y su deuda volvió como estaba.' : '.'),
        'success'
      );
      await this.cargarRecojosDelDia(true);
    } catch (err: any) {
      console.error('Error al eliminar el recojo:', err);
      this.mostrarToast('No se pudo eliminar el recojo: ' + (err?.message || ''), 'danger');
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
      const { data, error } = await db
        .from('salida_cilindros')
        .select('*')
        .like('garantia_nota', '%cancelado el%');
      if (error) throw error;

      const tiempo = (sal: any): number => {
        const v = sal.created_at || sal.fecha_salida || sal.fecha_registro || sal.fecha;
        return v ? new Date(v).getTime() : NaN;
      };

      // Salidas de ese cilindro que tienen un saldo cancelado y que fueron hechas antes del recojo
      const candidatas = (data || []).filter((sal: any) => {
        const t = tiempo(sal);
        return Array.isArray(sal.cilindros_egresados) &&
          sal.cilindros_egresados.some((x: any) =>
            normalizarSerie(x?.numero_serie || x?.numeroSerie || x?.serie || '') === serie) &&
          (!isFinite(t) || t <= fechaRecojo);
      });
      if (candidatas.length === 0) return false;
      const sal = candidatas.reduce((a: any, b: any) => (tiempo(b) > tiempo(a) ? b : a));

      // La última línea "Saldo S/ X cancelado el ... (antes dejó a cuenta S/ Y)" de la nota
      const lineas: string[] = String(sal.garantia_nota || '').split(' · ');
      let idx = -1;
      for (let i = lineas.length - 1; i >= 0; i--) {
        if (/^Saldo .+ cancelado el /.test(lineas[i])) { idx = i; break; }
      }
      if (idx < 0) return false;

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
    await this.cargarCilindrosEnSalida();
  }

  cerrarModalListaCilindros() {
    this.modalListaAbierto = false;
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

      this.cilindrosEnSalida = fuera.map(e => this.armarFicha(inventario.get(e.serie), e));
      await this.adjuntarNombresClientes(this.cilindrosEnSalida);
      await this.adjuntarDatosPrestamo(this.cilindrosEnSalida);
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

  /** Abre la ventana para elegir cómo pagó el cliente (Efectivo, Transferencia o Yape/Plin). */
  cancelarSaldo(p: any) {
    const saldo = this.saldoPendiente(p);
    if (!saldo || !p?.salidaId || this.cancelandoSaldo) return;
    this.pagoPendiente = p;
    this.pagoSaldo = saldo;
    this.modalPagoAbierto = true;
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

  /**
   * Cancela el saldo: el monto a cuenta pasa a ser el total y lo que resta queda en 0 (así cuadran los montos
   * que exige la base). Lo que había dejado a cuenta antes queda anotado, con la fecha y el detalle del pago.
   */
  private async ejecutarCancelarSaldo(p: any, saldo: number, detalle: string) {
    this.cancelandoSaldo = true;
    this.cdRef.detectChanges();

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
      [this.cilindroEncontrado, ...this.cilindrosEnSalida].forEach((c: any) => {
        if (c?._prestamo?.salidaId === p.salidaId) {
          c._prestamo.aCuenta = Number(p.total);
          c._prestamo.restante = 0;
        }
      });
      this.mostrarToast('Saldo cancelado. Ya puedes registrar el recojo.', 'success');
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

    if (!termino) {
      this.cilindrosEnSalidaFiltrados = [...this.cilindrosEnSalida];
      return;
    }

    this.cilindrosEnSalidaFiltrados = this.cilindrosEnSalida.filter((c: any) => {
      const serie = String(c.numero_serie || '').toLowerCase();
      const cliente = String(c._clienteNombre || '').toLowerCase();
      const gas = String(c.tipo_gas || '').toLowerCase();
      return serie.includes(termino) || cliente.includes(termino) || gas.includes(termino);
    });
  }

  /**
   * Se elige un cilindro directamente desde la lista (ya sabemos que salió
   * porque así se armó la lista), sin necesidad de volver a buscarlo por serie.
   */
  seleccionarCilindroDeLista(cil: any) {
    this.recojo.codigo_qr = cil.numero_serie;
    this.metodoIdentificacion = 'lista';
    this.trazaIAActual = null;
    this.cilindroEncontrado = cil;
    this.origenEntidadNombre = cil._clienteNombre || 'Cliente no especificado';
    this.recojo.cliente = this.origenEntidadNombre;
    this.modalListaAbierto = false;
    this.cdRef.detectChanges();
  }

  /**
   * El botón "Registrar Recojo" solo se habilita si ya se buscó el cilindro,
   * sigue siendo la misma serie que hay escrita en el campo, su último
   * movimiento es una salida (salió), y ya se eligió a qué almacén regresa.
   */
  hayCilindroValido(): boolean {
    return !!this.cilindroEncontrado &&
      normalizarSerie(this.cilindroEncontrado.numero_serie) === normalizarSerie(this.recojo.codigo_qr) &&
      haSalido(this.cilindroEncontrado._est) &&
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
   * Busca el cilindro por su serie/código QR y, si lo encuentra, autocompleta
   * "cliente" con a quién / a dónde salió. Solo se puede recoger un cilindro
   * que SALIÓ (su último movimiento es una salida): si figura dentro de
   * planta, es un recojo duplicado y se bloquea.
   */
  async buscarCilindro() {
    const serie = this.recojo.codigo_qr.trim();
    if (!serie) return;

    // En "Recojo cilindros de proveedor" cada cilindro buscado / escaneado se agrega a la tabla
    if (this.modoRecojo === 'proveedor') {
      await this.agregarCilindroProveedor(serie);
      return;
    }

    this.buscando = true;
    this.cilindroEncontrado = null;
    this.origenEntidadNombre = '';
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

      // 2) Estado actual = último movimiento en los historiales
      const estado = await obtenerEstado(this.supabase.supabase, data.numero_serie);

      if (!haSalido(estado)) {
        this.recojo.cliente = '';
        await this.mostrarAlerta(
          'No se puede recoger',
          `El cilindro ${data.numero_serie} figura EN ALMACÉN (último movimiento: ${estado.movimiento || 'ninguno, nunca ha tenido salida'}), no ha salido. ` +
          `Primero debe registrarse su Salida.`
        );
        return;
      }

      // Solo llega hasta acá si su último movimiento fue una salida
      this.cilindroEncontrado = this.armarFicha(data, estado);
      await this.adjuntarDatosPrestamo([this.cilindroEncontrado]);

      // 3) Resolver el nombre del cliente por separado (best-effort)
      this.origenEntidadNombre = await this.resolverNombreCliente(estado);
      this.recojo.cliente = this.origenEntidadNombre;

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

  async guardarRecojo() {
    if (this.cargando) return;

    if (!this.recojo.codigo_qr.trim() || !this.recojo.cliente.trim()) {
      this.mostrarToast('Por favor completa los campos obligatorios (*)', 'warning');
      return;
    }

    if (!this.almacenDestinoId) {
      this.mostrarToast('Selecciona a qué almacén regresa el cilindro.', 'warning');
      return;
    }

    // BLOQUEO: no se guarda si no se validó el cilindro (buscándolo o eligiéndolo
    // de la lista), o si la serie se editó después de buscar.
    if (!this.hayCilindroValido()) {
      await this.mostrarAlerta(
        'Cilindro no verificado',
        'Debes buscar el cilindro (botón de buscar, o eligiéndolo de la lista de cilindros que salieron) antes de registrar el recojo, y debe figurar como salido.'
      );
      return;
    }

    if (this.serviciosRecojo.some(sv => sv.clave === 'valvula' && sv.marcado && !sv.marca)) {
      this.mostrarToast('En "Cambio de válvula" elige el tipo de marca: China o Americana.', 'warning');
      return;
    }

    // El motivo del recojo es lo que se marcó como servicio (o "Llenado" si no se marcó ninguno)
    this.recojo.motivo = this.textoMotivoServicio();

    this.cargando = true;
    this.cdRef.detectChanges();

    // La serie se guarda estandarizada (misma forma siempre), sin importar cómo se escribió
    const serie = normalizarSerie(this.recojo.codigo_qr);
    const fechaRecojo = new Date();

    try {
      // Foto de los datos para el comprobante (antes de limpiar el formulario)
      const comprobante = await this.armarComprobante(fechaRecojo);
      const orden = await this.armarOrdenServicio(fechaRecojo, comprobante);

      // RE-VERIFICACIÓN: alguien más pudo haberlo recogido desde otro celular
      // mientras tenías este formulario abierto (evita recojos duplicados).
      const estadoActual = await obtenerEstado(this.supabase.supabase, serie);
      if (!haSalido(estadoActual)) {
        this.cargando = false;
        this.cdRef.detectChanges();
        await this.mostrarAlerta(
          'Ya no se puede recoger',
          'Este cilindro ya fue recogido (o ya no figura como salido) mientras completabas el formulario. Vuelve a buscarlo.'
        );
        this.resetFormulario();
        return;
      }

      // La firma del cliente se pide ANTES de registrar el recojo. Sin firma no se registra nada.
      this.cargando = false;
      this.cdRef.detectChanges();
      const firmas = await this.pedirFirmasRecojo(orden, 'Cliente', orden.usuario);
      if (!firmas) {
        await this.mostrarAlerta('Falta la firma', 'Sin la firma de quien recoge y del cliente no se puede registrar el recojo. No se guardó nada.');
        return;
      }
      orden.firmaUsuario = firmas.usuario;
      orden.firma = firmas.cliente;
      this.cargando = true;
      this.cdRef.detectChanges();

      // 1) Registro del recojo. Con este registro el cilindro vuelve a estar
      // DENTRO: el estado se calcula desde el historial, no hace falta
      // actualizar la tabla `cilindros`.
      const { error } = await this.supabase.supabase
        .from('recojos')
        .insert([
          {
            codigo_qr: serie,
            cliente: this.recojo.cliente,
            estado: this.recojo.estado,
            motivo: this.recojo.motivo,
            observaciones: this.recojo.observaciones,
            almacen_destino_id: this.almacenDestinoId,
            fecha_recojo: fechaRecojo.toISOString()
          }
        ]);

      if (error) throw error;

      // 2) El cilindro vuelve a ingresar al almacén: se deja un registro en el
      // Historial de Ingresos (fecha y almacén reales de este regreso). Es un
      // paso secundario: si falla, el recojo igual queda bien guardado.
      await this.registrarReingreso(serie);

      const nombreAlmacen = this.obtenerNombreAlmacenDestino();
      this.mostrarToast(`Recojo registrado. Cilindro de vuelta en ${nombreAlmacen}, a nombre de ${this.razonSocial}.`, 'success');

      // 3) Orden de servicio automática (queda PENDIENTE para planta / almacén)
      orden.id = await this.guardarOrdenServicio(orden);

      this.resetFormulario();

      // 4) La firma ya se pidió antes de registrar: se guarda en la orden de servicio
      if (orden.id && orden.firma) {
        await this.guardarFirmaOrden(orden.id, orden.firma);
      }
      if (orden.id && orden.firmaUsuario) {
        await this.guardarFirmaUsuarioOrden(orden.id, orden.firmaUsuario);
      }

      await this.ofrecerComprobante(comprobante, orden);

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
  private async registrarReingreso(serie: string) {
    try {
      const cil = this.cilindroEncontrado || {};
      const userRes = await this.supabase.supabase.auth.getUser();
      const usuarioId = userRes?.data?.user?.id || null;
      // Nombre de quien registra el recojo, para mostrarlo en reportes y PDF
      const nombreUsuario = await this.nombreUsuarioActual();

      const detalle = [
        `Recojo de ${this.recojo.cliente}`,
        `Estado: ${this.recojo.estado}`,
        `Motivo: ${this.recojo.motivo}`,
        this.recojo.observaciones ? this.recojo.observaciones.trim() : ''
      ].filter(t => t !== '').join(' | ');

      const { error } = await this.supabase.supabase
        .from('ingreso_cilindros')
        .insert([{
          propiedad: 'ELECTRAMETAL',
          cliente_id: null,
          estado: this.recojo.estado === 'Vacío' ? 'VACIO' : 'DEVOLUCION',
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
            metodo_identificacion: this.metodoIdentificacion,
            ...(this.trazaIAActual ? { ia: this.trazaIAActual } : {})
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
  private async armarComprobante(fechaRecojo: Date): Promise<any> {
    const cil = this.cilindroEncontrado || {};
    const est: EstadoCilindro | undefined = cil._est;

    let cliente: any = { nombre: this.recojo.cliente, documento: '', direccion: '' };
    if (est?.clienteId) {
      try {
        const { data } = await this.supabase.supabase
          .from('clientes')
          .select('nombre_razon_social, tipo_documento, num_documento, direccion')
          .eq('id', est.clienteId)
          .maybeSingle();
        if (data) {
          cliente = {
            nombre: data.nombre_razon_social || this.recojo.cliente,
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
      usuario: await this.nombreUsuarioActual(),
      fechaSalida: cil.fecha_ultima_salida ? new Date(cil.fecha_ultima_salida) : null,
      almacenOrigen: this.obtenerNombreAlmacenOrigen(),
      almacenDestino: this.obtenerNombreAlmacenDestino(),
      cliente,
      estado: this.recojo.estado,
      motivo: this.recojo.motivo,
      observaciones: (this.recojo.observaciones || '').trim(),
      cilindro: { ...cil, _est: undefined }
    };
  }

  /** Tras guardar el recojo: ofrece la orden de servicio y el comprobante antes de volver al inicio. */
  private async ofrecerComprobante(comprobante: any, orden: any) {
    const alert = await this.alertController.create({
      header: 'Recojo registrado',
      message: `El cilindro ${comprobante?.cilindro?.numero_serie || ''} regresó a ${comprobante?.almacenDestino || 'el almacén'}. Se generó su orden de servicio.`,
      backdropDismiss: false,
      buttons: [
        {
          text: 'Orden de servicio (PDF / imprimir)',
          handler: () => {
            this.descargarOrdenServicio(orden);
            return false; // deja el aviso abierto para poder cerrarlo después
          }
        },
        {
          text: 'Enviar orden por WhatsApp',
          handler: () => {
            this.enviarOrdenWhatsapp(orden);
            return false;
          }
        },
        {
          text: 'Enviar orden por correo',
          handler: () => {
            this.enviarOrdenCorreo(orden);
            return false;
          }
        },
        {
          text: 'Comprobante de devolución (PDF)',
          handler: () => {
            this.descargarComprobante(comprobante);
            return false;
          }
        },
        {
          text: 'Cerrar',
          role: 'cancel',
          handler: () => {
            this.router.navigate(['/home']);
          }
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

  descargarComprobante(c: any) {
    if (!c) return;
    const cil = c.cilindro || {};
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

    const nombre = String(cil.numero_serie || 'cilindro').replace(/[^a-zA-Z0-9_-]/g, '_');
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

  private serviciosMarcados(): { nombre: string; detalle: string; costo: number }[] {
    return this.serviciosRecojo
      .filter(sv => sv.marcado)
      .map(sv => ({
        nombre: sv.nombre,
        detalle: sv.clave === 'valvula' ? sv.marca : '',
        costo: Number(sv.costo) || 0
      }));
  }

  costoTotalServicios(): number {
    return this.serviciosMarcados().reduce((t, sv) => t + sv.costo, 0);
  }

  private textoMotivoServicio(): string {
    const marcados = this.serviciosMarcados();
    if (marcados.length === 0) return 'Llenado';
    return marcados.map(sv => sv.nombre + (sv.detalle ? ` (${sv.detalle})` : '')).join(', ');
  }

  private fmtMonto(n: any): string {
    return `S/ ${Number(n || 0).toFixed(2)}`;
  }

  /** Reúne los datos de la orden de servicio ANTES de limpiar el formulario. */
  private async armarOrdenServicio(fecha: Date, comprobante: any): Promise<any> {
    const cil = this.cilindroEncontrado || {};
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

    const marcados = this.serviciosMarcados();
    const servicios = marcados.length > 0 ? marcados : [{ nombre: 'Llenado', detalle: '', costo: 0 }];

    return {
      id: null as number | null,
      fecha,
      sucursal: this.obtenerNombreAlmacenDestino() || '-',
      cliente: this.recojo.cliente,
      serie: String(cil.numero_serie || this.recojo.codigo_qr).trim(),
      servicios,
      total: servicios.reduce((t, sv) => t + sv.costo, 0),
      estadoCilindro: this.recojo.estado,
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
    nombreUsuario: string
  ): Promise<{ usuario: string; cliente: string } | null> {
    const usuario = await this.pedirFirmaCliente({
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
      intro: `El ${etiquetaCliente.toLowerCase()} confirma el recojo y el servicio firmando en la pantalla (paso 2 de 2). Al confirmar se registra el recojo.`,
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
      `ORDEN DE SERVICIO - ${this.razonSocial}`,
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
    const asunto = encodeURIComponent(`Orden de servicio ${o.serie} - ${this.razonSocial}`);
    const cuerpo = encodeURIComponent(this.mensajeOrdenServicio(o));
    this.archivos.abrirEnlace(`mailto:${o.email || ''}?subject=${asunto}&body=${cuerpo}`);
  }

  descargarOrdenServicio(o: any) {
    const doc = this.construirPdfOrden(o);
    if (!doc) return;
    const nombre = String(o.serie || 'cilindro').replace(/[^a-zA-Z0-9_-]/g, '_');
    this.archivos.exportarPdf(doc, `orden_servicio_${nombre}.pdf`);
  }

  /**
   * Desde el historial: reconstruye la orden de servicio de un recojo (la busca en
   * `ordenes_servicio` por serie y por cercanía a la fecha del recojo) y la muestra
   * en una vista previa para poder imprimirla o descargarla.
   */
  async verOrdenDeRecojo(r: any, event?: Event) {
    event?.stopPropagation();
    if (!r || r._cargandoOrden) return;

    r._cargandoOrden = true;
    this.cdRef.detectChanges();

    try {
      const fechaRecojo = new Date(r.fecha_recojo);
      const { data, error } = await this.supabase.supabase
        .from('ordenes_servicio')
        .select('*')
        .ilike('numero_serie', this.escaparIlike(String(r.codigo_qr || '').trim()));

      if (error) throw error;

      // La orden se guarda segundos después del recojo: se toma la más cercana (máx. 1 hora)
      const distancia = (ord: any) => Math.abs(new Date(ord.created_at).getTime() - fechaRecojo.getTime());
      const cercanas = (data || []).filter((ord: any) => distancia(ord) <= 3600000);
      if (cercanas.length === 0) {
        this.mostrarToast('Este recojo no tiene una orden de servicio guardada.', 'warning');
        return;
      }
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

      const orden = {
        id: ord.id,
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

      this.abrirVisorPdf(orden);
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
    const cil = o.cilindro || {};
    this.ordenVista = o;
    this.vistaFecha = `${o.fecha.toLocaleDateString('es-PE')} ${this.fmtHora(o.fecha)}`;
    this.vistaServicios = (o.servicios || []).map((sv: any) => ({
      nombre: sv.nombre + (sv.detalle ? ` (${sv.detalle})` : ''),
      costo: this.fmtMonto(sv.costo)
    }));
    this.vistaTotal = this.fmtMonto(o.total);

    const filas: { t: string; v: string }[] = [
      { t: 'N° de serie', v: String(cil.numero_serie || o.serie || '-') },
      { t: 'Tipo de gas', v: String(cil.tipo_gas || '-').toUpperCase() },
      { t: 'Marca', v: String(cil.marca || '-') },
      { t: 'Año de fabricación', v: String(cil.anio_fabricacion || '-') },
      { t: 'Capacidad', v: this.capacidadTexto(cil) || '-' }
    ];
    if (cil.litros) filas.push({ t: 'Litros', v: `${cil.litros} L` });
    filas.push(
      { t: 'Color', v: String(cil.color || '-') },
      { t: 'Prueba hidrostática (PH)', v: String(cil.ph || '-') },
      { t: 'Procedencia', v: String(cil.procedencia || '-') },
      { t: 'Estado al recoger', v: String(o.estadoCilindro || '-') }
    );
    if (o.observaciones) filas.push({ t: 'Observaciones', v: o.observaciones });
    if (o.usuario) filas.push({ t: 'Registrado por', v: o.usuario });
    this.vistaFilas = filas;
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
        const nombre = String(this.ordenPdfActual?.serie || 'cilindro').replace(/[^a-zA-Z0-9_-]/g, '_');
        this.archivos.imprimirPdf(doc, `orden_servicio_${nombre}.pdf`);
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
    const cil = o.cilindro || {};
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

    // --- Encabezado ---
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text(this.razonSocial, M, y + 5);
    doc.setFontSize(10);
    doc.text(`Fecha: ${o.fecha.toLocaleDateString('es-PE')} ${this.fmtHora(o.fecha)}`, ANCHO - M, y + 5, { align: 'right' });
    y += 10;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(`RUC: ${this.rucProveedor}`, M, y);
    y += 7;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('ORDEN DE SERVICIO', M, y);
    y += 3;
    doc.setDrawColor(13, 148, 136);
    doc.setLineWidth(0.6);
    doc.line(M, y, ANCHO - M, y);
    y += 10;

    // --- Cuadro: Sucursal | Cliente | Nro. Serie | Motivo del servicio | Costo del servicio ---
    const cols = [
      { t: 'Sucursal', w: 28 },
      { t: 'Cliente', w: 44 },
      { t: 'Nro. Serie', w: 28 },
      { t: 'Motivo del servicio', w: 52 },
      { t: 'Costo del servicio', w: 30 }
    ];
    const LH = 4.6;   // alto de cada línea de texto
    const PAD = 3;    // margen interno de las celdas

    // Encabezado: el texto se parte en líneas si no cabe en su columna
    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.3);
    doc.setFillColor(204, 251, 241);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    const encabezados: string[][] = cols.map(c => doc.splitTextToSize(c.t, c.w - PAD * 2));
    const altoEnc = Math.max(...encabezados.map(h => h.length)) * LH + PAD * 2 - 1;

    // Cuerpo: una línea por motivo, con su costo alineado a la derecha
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    const motivoLineas: string[] = [];
    const costoLineas: string[] = [];
    o.servicios.forEach((sv: any) => {
      const texto = sv.nombre + (sv.detalle ? ` (${sv.detalle})` : '');
      const partes: string[] = doc.splitTextToSize(texto, cols[3].w - PAD * 2);
      partes.forEach((ln, i) => {
        motivoLineas.push(ln);
        costoLineas.push(i === 0 ? this.fmtMonto(sv.costo) : '');
      });
    });

    const celdas: string[][] = [
      doc.splitTextToSize(String(o.sucursal || '-'), cols[0].w - PAD * 2),
      doc.splitTextToSize(String(o.cliente || '-').toUpperCase(), cols[1].w - PAD * 2),
      doc.splitTextToSize(String(o.serie || '-'), cols[2].w - PAD * 2),
      motivoLineas,
      costoLineas
    ];
    const alto = Math.max(...celdas.map(c => c.length)) * LH + PAD * 2 - 1;

    asegurarEspacio(altoEnc + alto + 16);

    // Dibujo del encabezado (y = borde superior de la tabla)
    let x = M;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    cols.forEach((c, i) => {
      // El texto anterior cambia el color de relleno en el PDF: se vuelve a poner el turquesa en cada celda
      doc.setFillColor(204, 251, 241);
      doc.rect(x, y, c.w, altoEnc, 'FD');
      doc.text(encabezados[i], x + PAD, y + PAD + 2.2);
      x += c.w;
    });
    y += altoEnc;

    // Dibujo de la fila de datos, justo debajo del encabezado
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    x = M;
    celdas.forEach((lineas, i) => {
      doc.rect(x, y, cols[i].w, alto);
      if (i === 4) {
        doc.text(lineas, x + cols[i].w - PAD, y + PAD + 2.2, { align: 'right' });
      } else {
        doc.text(lineas, x + PAD, y + PAD + 2.2);
      }
      x += cols[i].w;
    });
    y += alto + 8;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(`COSTO TOTAL: ${this.fmtMonto(o.total)}`, ANCHO - M, y, { align: 'right' });
    y += 10;

    // --- Descripción detallada del cilindro ---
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

    seccion('DESCRIPCIÓN DEL CILINDRO');
    const capacidad = this.capacidadTexto(cil) || '-';

    fila('N° de serie', String(cil.numero_serie || o.serie || '-'));
    fila('Tipo de gas', String(cil.tipo_gas || '-').toUpperCase());
    fila('Marca', cil.marca || '-');
    fila('Año de fabricación', cil.anio_fabricacion || '-');
    fila('Capacidad', capacidad);
    if (cil.litros) fila('Litros', `${cil.litros} L`);
    fila('Color', cil.color || '-');
    fila('Prueba hidrostática (PH)', cil.ph || '-');
    fila('Procedencia', cil.procedencia || '-');
    fila('Estado al recoger', o.estadoCilindro || '-');
    if (o.observaciones) fila('Observaciones', o.observaciones);
    if (o.usuario) fila('Registrado por', o.usuario);

    // --- Firmas: quien recoge (usuario) y el cliente, igual que en la salida ---
    asegurarEspacio(52);
    y += 8;
    if (o.firmaUsuario) {
      doc.addImage(o.firmaUsuario, 'PNG', M + 42 - 35, y, 70, 28);
    }
    if (o.firma) {
      doc.addImage(o.firma, 'PNG', ANCHO - M - 42 - 35, y, 70, 28);
    }
    y += 30;
    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.3);
    doc.line(M + 6, y, M + 78, y);
    doc.line(ANCHO - M - 78, y, ANCHO - M - 6, y);
    y += 5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('RECOGIDO POR', M + 42, y, { align: 'center' });
    doc.text('ENTREGADO POR (CLIENTE)', ANCHO - M - 42, y, { align: 'center' });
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
      cliente: '',
      estado: 'Vacío',
      motivo: 'Llenado',
      observaciones: ''
    };
    this.serviciosRecojo.forEach(sv => { sv.marcado = false; sv.costo = null; sv.marca = ''; });
    this.cilindroEncontrado = null;
    this.origenEntidadNombre = '';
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