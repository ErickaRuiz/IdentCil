import { Component, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { NavController, AlertController, ToastController } from '@ionic/angular';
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
  IonModal
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { jsPDF } from 'jspdf';
import * as pdfjsLib from 'pdfjs-dist';
import {
  downloadOutline,
  eyeOutline,
  arrowBackOutline,
  documentTextOutline,
  timeOutline,
  createOutline,
  trashOutline,
  addCircleOutline,
  checkmarkDoneOutline,
  qrCodeOutline,
  cameraOutline,
  calendarOutline,
  locationOutline,
  businessOutline,
  personOutline,
  flaskOutline,
  chevronForwardOutline,
  readerOutline,
  swapHorizontalOutline,
  cashOutline,
  hourglassOutline,
  checkmarkCircleOutline,
  alertCircleOutline, cardOutline, shareSocialOutline } from 'ionicons/icons';

import { SupabaseService } from '../services/supabase';
import { normalizarSerie } from '../services/cilindro-estado';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import { MENSAJE_ESCANER_DESCARGANDO, prepararEscanerQR } from '../services/escaner-qr';
import { IdentificacionFotoService } from '../services/identificacion-foto';
import { ExportadorArchivosService } from '../services/exportador-archivos';

// Worker de pdf.js (se copia a src/assets/pdf.worker.min.js)
(pdfjsLib as any).GlobalWorkerOptions.workerSrc = new URL('assets/pdf.worker.min.js', document.baseURI).toString();

@Component({
  selector: 'app-historial-salidas',
  templateUrl: './historial_salida.html',
  styleUrls: ['./historial_salida.scss'],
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
    IonModal
  ]
})
export class HistorialSalidasPage {
  listaSalidas: any[] = [];
  cargando: boolean = false;

  // Mapa id -> nombre de almacén, cargado aparte (no depende de FK/join)
  mapaAlmacenes: { [id: number]: string } = {};
  listaAlmacenes: any[] = [];

  // Fecha (ms) del ÚLTIMO recojo de cada serie, leída de la tabla `recojos`.
  // Si un cilindro se recogió DESPUÉS de una salida, esa salida ya quedó
  // resuelta (el cilindro volvió) y deja de mostrarse en este historial.
  ultimoRecojoPorSerie: Map<string, number> = new Map();

  // id del registro de salida -> cilindros que se muestran en él (los que
  // todavía no se han recogido desde esta salida).
  visiblesPorId: Map<any, any[]> = new Map();

  // --- Reporte rápido y filtros (Propiedad, fechas, serie por escáner/cámara) ---
  busquedaSerie: string = '';
  filtroPropiedad: 'TODOS' | 'CLIENTE' | 'ELECTRAMETAL' = 'TODOS';
  fechaDesde: string = '';
  fechaHasta: string = '';
  // Sin filtros se cargan las 20 más recientes; con filtros se amplía para poder buscar atrás en el tiempo
  limiteConsulta: number = 20;
  private temporizadorFiltro: any = null;

  // Reporte de asignaciones (cilindros de ELECTRAMETAL entregados a clientes) por tipo de gas
  cargandoReporte: boolean = false;
  reporte: { cliente: string; total: number; gases: { gas: string; cilindros: { serie: string; capacidad: string; fecha: string }[] }[] }[] = [];
  reporteTotalesGas: { gas: string; total: number }[] = [];
  reporteTotal: number = 0;

  // --- Vista previa del comprobante PDF ---
  modalPreviewAbierto: boolean = false;
  cargandoPreview: boolean = false;
  paginasPreview: string[] = [];
  private docPreview: jsPDF | null = null;
  private numeroPreview: string = '';

  // --- Detalle / Modal ---
  modalDetalleAbierto: boolean = false;
  itemSeleccionado: any = null;
  // Nombre de quien entregó (usuario que registró la salida), para el bloque de firmas del detalle
  nombreEntregaDetalle: string = '';

  // Solo estos dos correos pueden eliminar un registro de salida; el resto
  // ni siquiera ve el botón de eliminar en las tarjetas.
  // TODO: reemplaza este segundo correo por el real del segundo usuario autorizado.
  private readonly CORREOS_AUTORIZADOS_ELIMINAR = [
    'ruizericka78@gmail.com',
    'davidruizpolo.drp@gmail.com'
  ];
  puedeEliminar: boolean = false;

  constructor(
    private supabaseService: SupabaseService,
    private navCtrl: NavController,
    private alertController: AlertController,
    private toastCtrl: ToastController,
    private cdRef: ChangeDetectorRef,
    private router: Router,
    private exportador: ExportadorArchivosService,
    private identificacionFoto: IdentificacionFotoService
  ) {
    addIcons({arrowBackOutline,qrCodeOutline,cameraOutline,documentTextOutline,calendarOutline,businessOutline,swapHorizontalOutline,locationOutline,personOutline,hourglassOutline,cashOutline,flaskOutline,readerOutline,createOutline,eyeOutline,trashOutline,chevronForwardOutline,cardOutline,downloadOutline,timeOutline,addCircleOutline,checkmarkDoneOutline,checkmarkCircleOutline,alertCircleOutline,shareSocialOutline});
  }

  ionViewWillEnter() {
    this.cargarHistorial();
    this.verificarPermisoEliminar();
  }

  /** Solo CORREOS_AUTORIZADOS_ELIMINAR pueden ver/usar el botón de eliminar. */
  async verificarPermisoEliminar() {
    try {
      const user = await this.supabaseService.getUser();
      const correo = (user?.email || '').trim().toLowerCase();
      this.puedeEliminar = this.CORREOS_AUTORIZADOS_ELIMINAR
        .map(c => c.toLowerCase())
        .includes(correo);
    } catch (err) {
      console.error('Error al verificar permisos de eliminación:', err);
      this.puedeEliminar = false;
    }
    this.cdRef.detectChanges();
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
   * Lee de `recojos` la fecha del último recojo de cada serie. Con eso se
   * sabe si una salida ya fue "cerrada" (el cilindro volvió) o si el
   * cilindro sigue afuera.
   */
  async cargarMovimientosRecojo() {
    const mapa = new Map<string, number>();

    try {
      const { data, error } = await this.supabaseService.supabase
        .from('recojos')
        .select('codigo_qr, fecha_recojo')
        .order('fecha_recojo', { ascending: false })
        .limit(1000);

      if (error) {
        console.error('Error al leer recojos:', error);
      } else {
        (data || []).forEach((fila: any) => {
          const serie = normalizarSerie(fila.codigo_qr);
          const fecha = Date.parse(fila.fecha_recojo);
          if (!serie || isNaN(fecha)) return;
          const previa = mapa.get(serie);
          if (previa === undefined || fecha > previa) mapa.set(serie, fecha);
        });
      }
    } catch (err) {
      console.error('Error inesperado al leer los recojos:', err);
    }

    this.ultimoRecojoPorSerie = mapa;
  }

  /**
   * Recalcula qué cilindros se muestran en cada tarjeta de salida. Los
   * registros vienen ordenados del más reciente al más antiguo, así que cada
   * serie se asigna a su salida MÁS RECIENTE (sin duplicados, aunque haya
   * salido varias veces). Se oculta si ya tiene un recojo posterior a esa
   * salida: ya volvió, así que deja de figurar como pendiente.
   */
  private recalcularVisibles(datos: any[]) {
    const asignadas = new Set<string>();
    const mapa = new Map<any, any[]>();

    for (const item of datos) {
      const fechaSalida = Date.parse(item?.created_at) || 0;
      const lista: any[] = Array.isArray(item?.cilindros_egresados) ? item.cilindros_egresados : [];

      const visibles = lista.filter((c: any) => {
        const serie = normalizarSerie(c?.numero_serie);
        if (!serie || asignadas.has(serie)) return false;
        asignadas.add(serie);

        const ultimoRecojo = this.ultimoRecojoPorSerie.get(serie) ?? 0;
        return ultimoRecojo <= fechaSalida; // true = todavía no se recoge
      });

      mapa.set(item.id, visibles);
    }

    this.visiblesPorId = mapa;
  }

  /** Cilindros de esta salida que aún no se han recogido. */
  cilindrosVisibles(item: any): any[] {
    return this.visiblesPorId.get(item?.id) || [];
  }

  async cargarHistorial() {
    this.cargando = true;
    this.cdRef.detectChanges();

    try {
      await Promise.all([
        this.cargarAlmacenes(),
        this.cargarMovimientosRecojo()
      ]);

      // Columnas del préstamo y de la garantía. Si la base aún no las tiene,
      // se reintenta sin ellas para que el historial siga funcionando.
      const columnasPrestamoGarantia = `
          unidad_prestamo,
          cantidad_prestamo,
          vencimiento_at,
          fecha_vencimiento,
          avisos_prestamo,
          garantia_total,
          garantia_monto,
          garantia_restante,
          garantia_moneda,
          garantia_nota,
          garantia_estado,`;

      const consultarSalidas = (extra: string) => this.supabaseService.supabase
        .from('salida_cilindros')
        .select(`
          id,
          created_at,
          estado,
          almacen_id,
          almacen_destino_id,
          observacion,
          responsable_recojo,
          dni_responsable_recojo,
          cilindros_egresados,
          cliente_id,
          usuario_id,${extra}
          clientes:cliente_id (
            id,
            nombre_razon_social,
            num_documento,
            tipo_documento,
            direccion
          )
        `)
        .order('created_at', { ascending: false })
        .limit(this.limiteConsulta);

      let { data, error } = await consultarSalidas(columnasPrestamoGarantia);
      if (error) {
        console.warn('No se pudieron leer las columnas de préstamo/garantía, se reintenta sin ellas:', error.message);
        ({ data, error } = await consultarSalidas(''));
      }

      if (error) {
        console.error('Error al obtener salidas:', error);
        this.listaSalidas = [];
      } else {
        const todas = await this.actualizarDatosCilindros(data || []);

        this.recalcularVisibles(todas);
        // Solo se muestran las salidas que aún tienen al menos un cilindro
        // pendiente de recojo; las que ya volvieron por completo dejan de
        // figurar aquí (viven en el historial de recojos / ingresos).
        this.listaSalidas = todas.filter((item: any) => this.cilindrosVisibles(item).length > 0);
      }
    } catch (err) {
      console.error('Error inesperado:', err);
      this.listaSalidas = [];
      this.visiblesPorId = new Map();
    } finally {
      this.cargando = false;
      this.cdRef.detectChanges();
    }
  }

  // Quién se llevó el cilindro
  // ===================== PROPIEDAD, FILTROS Y REPORTE =====================

  /** De quién es el cilindro: se lee de lo guardado en la salida (Cliente / Electrametal / Proveedor). */
  propiedadDe(cil: any): 'CLIENTE' | 'ELECTRAMETAL' | 'PROVEEDOR' | '' {
    if (String(cil?.dueno_tipo || '').toUpperCase() === 'PROVEEDOR') return 'PROVEEDOR';
    const p = String(cil?.propietario || '').toUpperCase();
    if (p === 'ELECTRAMETAL' || p === 'CLIENTE') return p;
    const tipo = String(cil?.tipo_despacho || '').toUpperCase();
    if (tipo === 'ASIGNACION' || tipo === 'PROVEEDOR') return 'ELECTRAMETAL';
    if (tipo === 'DEVOLUCION') return 'CLIENTE';
    if (tipo === 'DEVOLUCION_PROVEEDOR') return 'PROVEEDOR';
    return '';
  }

  /** Tipo de despacho de la salida (según lo guardado en sus cilindros): ASIGNACIÓN, DEVOLUCIÓN, etc. ('' si no se guardó). */
  etiquetaTipoDespacho(item: any): string {
    const cils: any[] = Array.isArray(item?.cilindros_egresados) ? item.cilindros_egresados : [];
    const tipo = String(cils.find((c: any) => c?.tipo_despacho)?.tipo_despacho || '').toUpperCase();
    if (tipo === 'ASIGNACION') return 'ASIGNACIÓN';
    if (tipo === 'DEVOLUCION') return 'DEVOLUCIÓN';
    if (tipo === 'PROVEEDOR') return 'ENVÍO A PROVEEDOR';
    if (tipo === 'DEVOLUCION_PROVEEDOR') return 'DEVOLUCIÓN A PROVEEDOR';
    return '';
  }

  /** Texto para mostrar: "Cliente", "Electrametal" o "Proveedor" ('' si el registro es antiguo y no lo guardó). */
  etiquetaPropiedad(cil: any): string {
    const p = this.propiedadDe(cil);
    if (p === 'CLIENTE') return 'Cliente';
    if (p === 'ELECTRAMETAL') return 'Electrametal';
    if (p === 'PROVEEDOR') return 'Proveedor';
    return '';
  }

  get hayFiltros(): boolean {
    return !!(this.busquedaSerie.trim() || this.fechaDesde || this.fechaHasta || this.filtroPropiedad !== 'TODOS');
  }

  private fechaLocal(iso: any): string {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dia = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${dia}`;
  }

  /** Salidas que cumplen los filtros; sin filtros es la misma lista de siempre. */
  get listaFiltrada(): any[] {
    if (!this.hayFiltros) return this.listaSalidas;
    const q = normalizarSerie(this.busquedaSerie);

    return this.listaSalidas.filter((item: any) => {
      const dia = this.fechaLocal(item?.created_at);
      if (this.fechaDesde && dia < this.fechaDesde) return false;
      if (this.fechaHasta && dia > this.fechaHasta) return false;

      const cils = this.cilindrosVisibles(item);
      if (this.filtroPropiedad !== 'TODOS' && !cils.some((c: any) => this.propiedadDe(c) === this.filtroPropiedad)) return false;
      if (q && !cils.some((c: any) => normalizarSerie(c?.numero_serie).includes(q))) return false;
      return true;
    });
  }

  cambiarPropiedad(valor: 'TODOS' | 'CLIENTE' | 'ELECTRAMETAL') {
    this.filtroPropiedad = valor;
    this.onFiltroCambia(true);
  }

  onFiltroCambia(inmediato = false) {
    clearTimeout(this.temporizadorFiltro);
    const ejecutar = () => {
      const limite = this.hayFiltros ? 500 : 20;
      if (limite !== this.limiteConsulta) {
        this.limiteConsulta = limite;
        this.cargarHistorial();
      }
      if (this.filtroPropiedad === 'ELECTRAMETAL') this.generarReporte();
      this.cdRef.detectChanges();
    };
    if (inmediato) ejecutar();
    else this.temporizadorFiltro = setTimeout(ejecutar, 350);
  }

  limpiarFiltros() {
    this.busquedaSerie = '';
    this.filtroPropiedad = 'TODOS';
    this.fechaDesde = '';
    this.fechaHasta = '';
    this.reporte = [];
    this.reporteTotalesGas = [];
    this.reporteTotal = 0;
    this.onFiltroCambia(true);
  }

  /** Escanea el código de barras o QR y lo usa como búsqueda. */
  async escanearBusqueda() {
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
      const codigo = barcodes?.[0]?.rawValue;
      if (codigo) {
        this.busquedaSerie = codigo;
        this.onFiltroCambia(true);
      }
    } catch (err: any) {
      this.mostrarToast('Error al escanear: ' + (err?.message || err), 'danger');
    }
  }

  /** Fotografía el troquelado: la IA propone la serie y se usa como búsqueda. */
  async fotoBusqueda() {
    const resultado = await this.identificacionFoto.identificar();
    if (!resultado) return;
    this.busquedaSerie = resultado.serie;
    this.onFiltroCambia(true);
  }

  /**
   * Reporte de asignaciones: cilindros de ELECTRAMETAL entregados a cada cliente, por tipo de gas,
   * dentro del rango de fechas. Lee la base completa del rango (no solo los pendientes de recojo).
   */
  async generarReporte() {
    this.cargandoReporte = true;
    this.cdRef.detectChanges();

    try {
      let consulta: any = this.supabaseService.supabase
        .from('salida_cilindros')
        .select('id, created_at, cliente_id, cilindros_egresados, clientes:cliente_id ( nombre_razon_social )')
        .not('cliente_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(2000);

      if (this.fechaDesde) consulta = consulta.gte('created_at', new Date(`${this.fechaDesde}T00:00:00`).toISOString());
      if (this.fechaHasta) consulta = consulta.lte('created_at', new Date(`${this.fechaHasta}T23:59:59.999`).toISOString());

      const { data, error } = await consulta;
      if (error) {
        console.error('Error al generar el reporte:', error);
        this.mostrarToast('No se pudo generar el reporte: ' + error.message, 'danger');
        this.reporte = [];
        return;
      }

      const q = normalizarSerie(this.busquedaSerie);
      const porCliente = new Map<string, Map<string, { serie: string; capacidad: string; fecha: string }[]>>();
      const totalesGas = new Map<string, number>();
      let total = 0;

      for (const salida of (data || []) as any[]) {
        const lista: any[] = Array.isArray(salida?.cilindros_egresados) ? salida.cilindros_egresados : [];
        const cliente = String(salida?.clientes?.nombre_razon_social || 'CLIENTE NO REGISTRADO').toUpperCase();

        for (const c of lista) {
          if (this.propiedadDe(c) !== 'ELECTRAMETAL') continue;
          if (q && !normalizarSerie(c?.numero_serie).includes(q)) continue;

          const gas = String(c?.tipo_gas || 'SIN GAS').toUpperCase();
          const gases = porCliente.get(cliente) || new Map();
          const filas = gases.get(gas) || [];
          filas.push({ serie: String(c?.numero_serie || ''), capacidad: this.obtenerCapacidadCilindro(c), fecha: salida.created_at });
          gases.set(gas, filas);
          porCliente.set(cliente, gases);

          totalesGas.set(gas, (totalesGas.get(gas) || 0) + 1);
          total++;
        }
      }

      this.reporte = Array.from(porCliente.entries())
        .map(([cliente, gases]) => {
          const lista = Array.from(gases.entries()).map(([gas, cilindros]) => ({ gas, cilindros }));
          return { cliente, total: lista.reduce((s, g) => s + g.cilindros.length, 0), gases: lista };
        })
        .sort((a, b) => a.cliente.localeCompare(b.cliente));
      this.reporteTotalesGas = Array.from(totalesGas.entries()).map(([gas, t]) => ({ gas, total: t }));
      this.reporteTotal = total;
    } catch (err: any) {
      console.error('Error inesperado en el reporte:', err);
      this.reporte = [];
    } finally {
      this.cargandoReporte = false;
      this.cdRef.detectChanges();
    }
  }

  // ===================== FIRMA DIGITAL DEL CLIENTE =====================

  /** Campos donde se guarda cada firma, dentro del primer cilindro. */
  private camposFirma(quien: 'CLIENTE' | 'ENTREGA') {
    return quien === 'ENTREGA'
      ? { img: 'firma_entrega', fecha: 'firma_entrega_fecha' }
      : { img: 'firma_cliente', fecha: 'firma_fecha' };
  }

  /** Imagen (data URL) de la firma guardada en la salida, o '' si aún no se firmó. */
  firmaDe(item: any, quien: 'CLIENTE' | 'ENTREGA' = 'CLIENTE'): string {
    const { img } = this.camposFirma(quien);
    const lista: any[] = Array.isArray(item?.cilindros_egresados) ? item.cilindros_egresados : [];
    return String(lista.find((c: any) => c?.[img])?.[img] || '');
  }

  firmaFechaDe(item: any, quien: 'CLIENTE' | 'ENTREGA' = 'CLIENTE'): Date | null {
    const { fecha } = this.camposFirma(quien);
    const lista: any[] = Array.isArray(item?.cilindros_egresados) ? item.cilindros_egresados : [];
    const crudo = lista.find((c: any) => c?.[fecha])?.[fecha];
    if (!crudo) return null;
    const d = new Date(crudo);
    return isNaN(d.getTime()) ? null : d;
  }

  estaFirmado(item: any, quien: 'CLIENTE' | 'ENTREGA' = 'CLIENTE'): boolean {
    return !!this.firmaDe(item, quien);
  }

  /** Las dos firmas del comprobante: quien entrega y el cliente. */
  firmasCompletas(item: any): boolean {
    return this.estaFirmado(item, 'ENTREGA') && this.estaFirmado(item, 'CLIENTE');
  }

  /** Texto de la etiqueta de la tarjeta. */
  textoEstadoFirmas(item: any): string {
    const e = this.estaFirmado(item, 'ENTREGA');
    const c = this.estaFirmado(item, 'CLIENTE');
    if (e && c) return 'Firmado: entrega y cliente';
    if (!e && !c) return 'Pendiente: firma de entrega y del cliente';
    return e ? 'Pendiente: firma del cliente' : 'Pendiente: firma de entrega';
  }

  // --- Firma del cliente en pantalla (misma lógica que el Recojo) ---
  modalFirmaAbierta: boolean = false;
  ordenPorFirmar: any = null;
  hayFirma: boolean = false;
  private canvasFirma: HTMLCanvasElement | null = null;
  private dibujando: boolean = false;
  private resolverFirma: ((firma: string | null) => void) | null = null;

  pedirFirmaCliente(resumen: any): Promise<string | null> {
    this.ordenPorFirmar = resumen;
    this.hayFirma = false;
    return new Promise(resolve => {
      this.resolverFirma = resolve;
      this.modalFirmaAbierta = true;
      this.cdRef.detectChanges();
    });
  }

  prepararCanvasFirma() {
    this.canvasFirma = document.getElementById('canvasFirmaHistorial') as HTMLCanvasElement | null;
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

  private cerrarModalFirma(firma: string | null) {
    const resolver = this.resolverFirma;
    this.resolverFirma = null;
    this.modalFirmaAbierta = false;
    this.dibujando = false;
    this.cdRef.detectChanges();
    resolver?.(firma);
  }

  alCerrarseModalFirma() {
    if (this.resolverFirma) this.cerrarModalFirma(null);
    this.modalFirmaAbierta = false;
  }

  /**
   * Abre la pantalla de firma y guarda el resultado en la salida. Sirve para firmar una
   * salida que se registró sin firma y también para volver a firmar una ya firmada.
   * El PDF (ver / descargar / compartir / imprimir) ya sale con la firma.
   */
  async firmarSalida(item: any, quien: 'CLIENTE' | 'ENTREGA' = 'CLIENTE', event?: Event) {
    event?.stopPropagation();
    if (!item?.id) return;

    const visibles = this.cilindrosVisibles(item);
    const items = visibles.map((c: any) => ({ izq: `Serie ${c?.numero_serie || '-'}`, der: String(c?.tipo_gas || '') }));
    const yaFirmado = this.estaFirmado(item, quien);

    let datosPantalla: any;
    if (quien === 'ENTREGA') {
      const guardado = (Array.isArray(item.cilindros_egresados) ? item.cilindros_egresados : []).find((c: any) => c?.registrado_por)?.registrado_por;
      datosPantalla = {
        titulo: yaFirmado ? 'Volver a firmar (entrega)' : 'Firma de quien entrega',
        intro: 'Quien entrega los cilindros firma en la pantalla.',
        etiqueta: 'Entregado por',
        nombre: guardado ? String(guardado) : await this.nombreUsuario(item.usuario_id)
      };
    } else {
      datosPantalla = {
        titulo: yaFirmado ? 'Volver a firmar (cliente)' : 'Firma del cliente',
        intro: 'El cliente confirma la entrega de los cilindros firmando en la pantalla.',
        etiqueta: item?.clientes ? 'Cliente' : (this.datoProveedor(item, 'destino_nombre') ? 'Proveedor' : 'Cliente'),
        nombre: this.obtenerNombreEntidad(item)
      };
    }

    const data = await this.pedirFirmaCliente({
      ...datosPantalla,
      textoSalir: 'Cancelar',
      items,
      total: `Total de cilindros: ${visibles.length}`
    });
    if (!data) return;

    const { img, fecha } = this.camposFirma(quien);
    const ahoraISO = new Date().toISOString();
    // La firma vive solo en el primer cilindro: se quita de los demás por si había otra
    const aplicar = (lista: any[]) => lista.map((c: any, i: number) => {
      const copia: any = { ...(c || {}) };
      delete copia[img];
      delete copia[fecha];
      return i === 0 ? { ...copia, [img]: String(data), [fecha]: ahoraISO } : copia;
    });

    try {
      // Se lee el JSON original de la base (no el que se muestra en pantalla, que ya trae
      // contenido/unidad actualizados) para modificar solo la firma.
      const { data: fila, error: errLeer } = await this.supabaseService.supabase
        .from('salida_cilindros')
        .select('cilindros_egresados')
        .eq('id', item.id)
        .single();
      if (errLeer) throw errLeer;

      const originales: any[] = Array.isArray(fila?.cilindros_egresados) ? fila.cilindros_egresados : [];
      if (originales.length === 0) throw new Error('El registro no tiene cilindros.');

      const { error } = await this.supabaseService.supabase
        .from('salida_cilindros')
        .update({ cilindros_egresados: aplicar(originales) })
        .eq('id', item.id);
      if (error) throw error;

      // Se refleja en pantalla sin recargar todo el historial
      item.cilindros_egresados = aplicar(Array.isArray(item.cilindros_egresados) ? item.cilindros_egresados : []);

      await this.mostrarToast(
        this.firmasCompletas(item)
          ? 'Firma guardada. El comprobante ya sale con las dos firmas.'
          : 'Firma guardada. Falta la otra firma para completar el comprobante.',
        'success'
      );
    } catch (err: any) {
      console.error('Error al guardar la firma:', err);
      await this.mostrarAlerta('Error', err?.message || 'No se pudo guardar la firma.');
    } finally {
      this.cdRef.detectChanges();
    }
  }

  /**
   * Elimina una firma (la de quien entrega o la del cliente) de la salida, previa confirmación.
   * Después se puede volver a firmar desde el mismo panel.
   */
  async eliminarFirma(item: any, quien: 'CLIENTE' | 'ENTREGA', event?: Event) {
    event?.stopPropagation();
    if (!item?.id || !this.estaFirmado(item, quien)) return;

    const nombre = quien === 'ENTREGA' ? 'de quien entrega' : 'del cliente';
    const alerta = await this.alertController.create({
      header: 'Eliminar firma',
      message: `¿Seguro que deseas eliminar la firma ${nombre}? El comprobante saldrá sin esa firma hasta que se vuelva a firmar.`,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Eliminar', role: 'destructive', handler: () => this.quitarFirma(item, quien) }
      ]
    });
    await alerta.present();
  }

  private async quitarFirma(item: any, quien: 'CLIENTE' | 'ENTREGA') {
    const { img, fecha } = this.camposFirma(quien);
    const sinFirma = (lista: any[]) => lista.map((c: any) => {
      const copia: any = { ...(c || {}) };
      delete copia[img];
      delete copia[fecha];
      return copia;
    });

    try {
      // Se lee el JSON original de la base para tocar solo la firma
      const { data: fila, error: errLeer } = await this.supabaseService.supabase
        .from('salida_cilindros')
        .select('cilindros_egresados')
        .eq('id', item.id)
        .single();
      if (errLeer) throw errLeer;

      const originales: any[] = Array.isArray(fila?.cilindros_egresados) ? fila.cilindros_egresados : [];
      const { error } = await this.supabaseService.supabase
        .from('salida_cilindros')
        .update({ cilindros_egresados: sinFirma(originales) })
        .eq('id', item.id);
      if (error) throw error;

      item.cilindros_egresados = sinFirma(Array.isArray(item.cilindros_egresados) ? item.cilindros_egresados : []);
      await this.mostrarToast('Firma eliminada.', 'success');
    } catch (err: any) {
      console.error('Error al eliminar la firma:', err);
      await this.mostrarAlerta('Error', err?.message || 'No se pudo eliminar la firma.');
    } finally {
      this.cdRef.detectChanges();
    }
  }

  // ===================== PRÉSTAMO =====================

  // Momento exacto en que vence el préstamo (null si la salida no tiene préstamo)
  vencimientoDe(item: any): Date | null {
    const crudo = item?.vencimiento_at || item?.fecha_vencimiento;
    if (!crudo) return null;
    const d = new Date(crudo);
    return isNaN(d.getTime()) ? null : d;
  }

  // Ej.: "7 días", "6 horas"
  textoPrestamo(item: any): string {
    const n = Number(item?.cantidad_prestamo);
    if (!n) return 'con plazo';
    if (item?.unidad_prestamo === 'HORAS') return `${n} ${n === 1 ? 'hora' : 'horas'}`;
    return `${n} ${n === 1 ? 'día' : 'días'}`;
  }

  prestamoVencido(item: any): boolean {
    const v = this.vencimientoDe(item);
    return !!v && v.getTime() < Date.now();
  }

  // Ej.: "Faltan 3 días", "Vencido hace 5 horas"
  tiempoRestante(item: any): string {
    const v = this.vencimientoDe(item);
    if (!v) return '';

    const diff = v.getTime() - Date.now();
    const abs = Math.abs(diff);
    const horas = Math.floor(abs / 3600000);

    let cantidad: string;
    if (horas >= 48) {
      const dias = Math.floor(horas / 24);
      cantidad = `${dias} días`;
    } else if (horas >= 1) {
      cantidad = `${horas} ${horas === 1 ? 'hora' : 'horas'}`;
    } else {
      const min = Math.max(1, Math.floor(abs / 60000));
      cantidad = `${min} ${min === 1 ? 'minuto' : 'minutos'}`;
    }

    return diff < 0 ? `Vencido hace ${cantidad}` : `Faltan ${cantidad}`;
  }

  // Avisos programados con su estado (enviado o pendiente)
  avisosDe(item: any): { tipo: string; cuando: Date | null; enviado: boolean }[] {
    let lista: any = item?.avisos_prestamo;
    if (typeof lista === 'string') {
      try { lista = JSON.parse(lista); } catch { lista = []; }
    }
    if (!Array.isArray(lista)) return [];

    return lista.map((a: any) => {
      const d = a?.cuando ? new Date(a.cuando) : null;
      return {
        tipo: String(a?.tipo || 'Aviso'),
        cuando: d && !isNaN(d.getTime()) ? d : null,
        enviado: !!a?.enviado
      };
    });
  }

  // ===================== GARANTÍA =====================

  tieneGarantia(item: any): boolean {
    return item?.garantia_monto !== null && item?.garantia_monto !== undefined;
  }

  // Monto formateado con su moneda (S/ o US$). Devuelve '—' si no hay dato.
  montoGarantia(item: any, campo: 'total' | 'cuenta' | 'restante'): string {
    const simbolo = item?.garantia_moneda === 'USD' ? 'US$' : 'S/';
    const cuenta = item?.garantia_monto !== null && item?.garantia_monto !== undefined ? Number(item.garantia_monto) : null;
    const total = item?.garantia_total !== null && item?.garantia_total !== undefined ? Number(item.garantia_total) : null;

    let valor: number | null = null;
    if (campo === 'cuenta') valor = cuenta;
    else if (campo === 'total') valor = total;
    else if (item?.garantia_restante !== null && item?.garantia_restante !== undefined) valor = Number(item.garantia_restante);
    else if (total !== null && cuenta !== null) valor = Math.round((total - cuenta) * 100) / 100;

    return valor === null || !isFinite(valor) ? '—' : `${simbolo} ${valor.toFixed(2)}`;
  }

  estadoGarantiaTexto(item: any): string {
    const e = String(item?.garantia_estado || 'RETENIDA').toUpperCase();
    if (e === 'DEVUELTA') return 'Devuelta';
    if (e === 'APLICADA') return 'Aplicada como pago';
    return 'Retenida';
  }

  obtenerNombreEntidad(item: any): string {
    if (item?.clientes?.nombre_razon_social) {
      return item.clientes.nombre_razon_social.toUpperCase();
    }
    // Salida a un proveedor: su nombre queda guardado junto a los cilindros
    const prov = this.datoProveedor(item, 'destino_nombre');
    if (prov) return `${prov.toUpperCase()} (PROVEEDOR)`;
    return 'CLIENTE NO REGISTRADO';
  }

  obtenerDocumentoEntidad(item: any): string {
    return item?.clientes?.num_documento || this.datoProveedor(item, 'destino_documento') || '';
  }

  /**
   * Tipo de documento a mostrar: "RUC" o "DNI". Se toma del registro del cliente;
   * si no viene (o no es claro), se deduce por la longitud: 11 dígitos = RUC, 8 = DNI.
   * Los proveedores siempre se identifican con RUC.
   */
  etiquetaDocumento(item: any): string {
    const numero = String(this.obtenerDocumentoEntidad(item)).replace(/\D/g, '');
    const tipo = String(item?.clientes?.tipo_documento || '').trim().toUpperCase();

    if (tipo === 'RUC' || tipo === 'DNI') return tipo;
    if (numero.length === 11) return 'RUC';
    if (numero.length === 8) return 'DNI';
    if (tipo) return tipo;
    return item?.clientes ? 'Documento' : 'RUC';
  }

  // Dato del proveedor guardado dentro de los cilindros de la salida
  private datoProveedor(item: any, campo: string): string {
    const lista: any[] = Array.isArray(item?.cilindros_egresados) ? item.cilindros_egresados : [];
    const c = lista.find((x: any) => x?.destino_tipo === 'PROVEEDOR' && x?.[campo]);
    return c ? String(c[campo]).trim() : '';
  }

  // Dirección del cliente/empresa según su registro de clientes. Si el cliente ya no
  // tiene dirección, se usa la que quedó guardada con los cilindros de la salida.
  obtenerDireccionEntidad(item: any): string {
    const delRegistro = item?.clientes?.direccion;
    if (delRegistro && String(delRegistro).trim()) return String(delRegistro).trim();

    const lista: any[] = Array.isArray(item?.cilindros_egresados) ? item.cilindros_egresados : [];
    const guardada = lista.find((c: any) => c?.destino_direccion)?.destino_direccion;
    return guardada ? String(guardada).trim() : '';
  }

  // De dónde salió el cilindro
  obtenerNombreAlmacen(item: any): string {
    if (item?.almacen_id && this.mapaAlmacenes[item.almacen_id]) {
      return this.mapaAlmacenes[item.almacen_id];
    }
    return item?.almacen_id ? `Almacén #${item.almacen_id}` : 'No especificado';
  }

  // A qué almacén se transfirió (solo aplica si fue un movimiento interno)
  obtenerNombreAlmacenDestino(item: any): string {
    if (item?.almacen_destino_id && this.mapaAlmacenes[item.almacen_destino_id]) {
      return this.mapaAlmacenes[item.almacen_destino_id];
    }
    return item?.almacen_destino_id ? `Almacén #${item.almacen_destino_id}` : '';
  }

  // ===== COMPROBANTE DE ENTREGA EN PDF =====

  /**
   * Genera el comprobante de entrega al cliente: datos del cliente, su
   * ubicación, el almacén de salida, la fecha y hora, y todos los cilindros
   * que se llevó con su gas y capacidad.
   */
  /**
   * Nombre del usuario que registró la salida. Si es la persona que tiene la
   * sesión abierta, se toma de su cuenta; si no, se busca en la tabla de
   * perfiles/usuarios por su id.
   */
  private async nombreUsuario(id: any): Promise<string> {
    let email = '';
    try {
      const { data } = await this.supabaseService.supabase.auth.getUser();
      const u: any = data?.user;
      if (u && (!id || u.id === id)) {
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
          const { data, error } = await this.supabaseService.supabase.from(tabla).select('*').eq('id', id).maybeSingle();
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

  /** Nombre de quien entregó: el guardado con la salida o, si no hay, el del usuario que la registró. */
  private async nombreEntrega(item: any): Promise<string> {
    const guardado = (Array.isArray(item?.cilindros_egresados) ? item.cilindros_egresados : [])
      .find((c: any) => c?.registrado_por)?.registrado_por;
    return guardado ? String(guardado) : await this.nombreUsuario(item?.usuario_id);
  }

  async descargarComprobante(item: any, event?: Event) {
    event?.stopPropagation();
    if (!item) return;
    const { doc, numero } = await this.construirComprobante(item);
    await this.exportador.exportarPdf(doc, `comprobante_entrega_${numero}`);
  }

  /** Abre el menú de compartir del celular (WhatsApp, correo...) con el comprobante en PDF para enviarlo al cliente. */
  async compartirComprobante(item: any, event?: Event) {
    event?.stopPropagation();
    if (!item || item._compartiendo) return;

    item._compartiendo = true;
    this.cdRef.detectChanges();
    try {
      const { doc, numero } = await this.construirComprobante(item);
      const r = await this.exportador.compartirPdf(
        doc.output('blob'),
        `comprobante_entrega_${numero}.pdf`,
        `Comprobante de entrega N° ${numero} - ${this.obtenerNombreEntidad(item)}`
      );
      if (r === 'descargado') {
        const toast = await this.toastCtrl.create({
          message: 'Este dispositivo no permite compartir directo. Se descargó el PDF para enviarlo desde sus archivos.',
          duration: 5000,
          color: 'warning'
        });
        await toast.present();
      }
    } catch (e) {
      console.error('Error al compartir el comprobante', e);
      const toast = await this.toastCtrl.create({
        message: 'No se pudo compartir el comprobante: ' + ((e as any)?.message || e),
        duration: 6000,
        color: 'danger'
      });
      await toast.present();
    } finally {
      item._compartiendo = false;
      this.cdRef.detectChanges();
    }
  }

  // Muestra el comprobante tal como saldrá en el PDF, antes de descargarlo
  async verComprobante(item: any, event?: Event) {
    event?.stopPropagation();
    if (!item) return;

    this.paginasPreview = [];
    this.docPreview = null;
    this.cargandoPreview = true;
    this.modalPreviewAbierto = true;
    this.cdRef.detectChanges();

    try {
      const { doc, numero } = await this.construirComprobante(item);
      this.docPreview = doc;
      this.numeroPreview = numero;
      this.paginasPreview = await this.renderizarPaginas(doc);
    } catch (e) {
      console.error('Error al generar la vista previa', e);
      const toast = await this.toastCtrl.create({
        message: 'No se pudo generar la vista previa: ' + ((e as any)?.message || e),
        duration: 8000,
        color: 'danger'
      });
      await toast.present();
    } finally {
      this.cargandoPreview = false;
      this.cdRef.detectChanges();
    }
  }

  async descargarDesdePreview() {
    if (!this.docPreview) return;
    await this.exportador.exportarPdf(this.docPreview, `comprobante_entrega_${this.numeroPreview}`);
  }

  cerrarPreview() {
    this.modalPreviewAbierto = false;
    this.paginasPreview = [];
    this.docPreview = null;
  }

  // Convierte cada página del PDF en una imagen para mostrarla en pantalla
  private async renderizarPaginas(doc: jsPDF): Promise<string[]> {
    const data = new Uint8Array(doc.output('arraybuffer'));
    const pdf = await (pdfjsLib as any).getDocument({ data }).promise;
    const imagenes: string[] = [];

    for (let i = 1; i <= pdf.numPages; i++) {
      const pagina = await pdf.getPage(i);
      const viewport = pagina.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await pagina.render({ canvasContext: ctx, viewport }).promise;
      imagenes.push(canvas.toDataURL('image/jpeg', 0.85));
    }
    return imagenes;
  }

  // Arma el PDF del comprobante (sin descargarlo)
  private async construirComprobante(item: any): Promise<{ doc: jsPDF; numero: string }> {
    // Logo de la empresa (si no se puede cargar, el comprobante sale igual sin logo)
    const logo = await this.cargarLogo();
    const guardado = (Array.isArray(item.cilindros_egresados) ? item.cilindros_egresados : []).find((c: any) => c?.registrado_por)?.registrado_por;
    const usuario = guardado ? String(guardado) : await this.nombreUsuario(item.usuario_id);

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

    const fecha = new Date(item.created_at);
    const horaTxt = isNaN(fecha.getTime()) ? '-' :
      fecha.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: true });
    const numero = String(item.id ?? '').padStart(6, '0');

    // Cilindros que se entregaron en esta salida (todos los del registro)
    const cilindros: any[] = Array.isArray(item.cilindros_egresados) ? item.cilindros_egresados : [];

    // Estado con el que salieron los cilindros (se elige al registrar la salida)
    const estadoTxt = this.formatearEstadoSalida(item.estado);

    // --- Encabezado (logo a la izquierda y textos a su lado) ---
    const yInicio = y;
    let xTexto = M;
    let altoLogo = 0;
    if (logo) {
      altoLogo = 16;
      let anchoLogo = altoLogo * logo.w / logo.h;
      if (anchoLogo > 45) {
        anchoLogo = 45;
        altoLogo = anchoLogo * logo.h / logo.w;
      }
      doc.addImage(logo.dataUrl, 'PNG', M, yInicio, anchoLogo, altoLogo);
      xTexto = M + anchoLogo + 5;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text('ELECTRAMETAL NORPERÚ S.A.C.', xTexto, y + 5);
    doc.setFontSize(10);
    doc.text(`N° ${numero}`, ANCHO - M, y + 5, { align: 'right' });
    y += 11;
    doc.setFontSize(13);
    doc.text('COMPROBANTE DE ENTREGA DE CILINDROS', xTexto, y);
    y = Math.max(y, yInicio + altoLogo);
    y += 3;
    doc.setDrawColor(225, 29, 72);
    doc.setLineWidth(0.6);
    doc.line(M, y, ANCHO - M, y);
    y += 8;

    // --- Datos de la salida y del cliente (formato boleta: 2 columnas, compacto) ---
    const COL_W = (ANCHO - M * 2 - 6) / 2;   // ancho de cada columna
    const X_IZQ = M;
    const X_DER = M + COL_W + 6;
    const LABEL_W = 36;                       // ancho reservado para la etiqueta

    // Dibuja una celda (etiqueta + valor con salto de línea) y devuelve cuántas líneas ocupó
    const celda = (x: number, etiqueta: string, valor: string): number => {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      const etiquetaTxt = `${etiqueta}:`;
      const xValor = x + Math.max(LABEL_W, doc.getTextWidth(etiquetaTxt) + 2);
      doc.text(etiquetaTxt, x, y);
      doc.setFont('helvetica', 'normal');
      const lineas: string[] = doc.splitTextToSize(valor || '-', COL_W - (xValor - x));
      doc.text(lineas, xValor, y);
      return lineas.length;
    };

    // Fila con una o dos celdas. Si falta la de la derecha, la izquierda ocupa la fila sola.
    const par = (izq: [string, string], der?: [string, string]) => {
      asegurarEspacio(10);
      const l1 = celda(X_IZQ, izq[0], izq[1]);
      const l2 = der ? celda(X_DER, der[0], der[1]) : 1;
      y += Math.max(l1, l2) * 3.8 + 1.4;
    };

    const docProveedor = this.datoProveedor(item, 'destino_documento');
    const clienteDoc = item?.clientes
      ? `${this.etiquetaDocumento(item)}: ${item.clientes.num_documento || '-'}`
      : (docProveedor ? `RUC: ${docProveedor}` : '-');
    const etiquetaEntidad = item?.clientes || !this.datoProveedor(item, 'destino_nombre') ? 'Cliente / Empresa' : 'Proveedor';
    const fechaCorta = isNaN(fecha.getTime()) ? '-' : fecha.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric' });

    par(['Registrado por', usuario], ['Fecha y hora', `${fechaCorta} · ${horaTxt}`]);
    par([etiquetaEntidad, this.obtenerNombreEntidad(item)], [item?.clientes ? this.etiquetaDocumento(item) : 'RUC', (clienteDoc.split(': ')[1] || '-')]);
    par(['Dirección / Ubicación', this.obtenerDireccionEntidad(item) || 'No registrada'], ['Salió del almacén', this.obtenerNombreAlmacen(item)]);
    if (item?.responsable_recojo || item?.dni_responsable_recojo) {
      par(['Responsable de recojo', String(item.responsable_recojo || '-')], ['DNI', String(item.dni_responsable_recojo || '-')]);
    }
    const destino = this.obtenerNombreAlmacenDestino(item);
    par(['Estado al despachar', estadoTxt], destino ? ['Transferido al almacén', destino] : undefined);

    // Préstamo y garantía en un recuadro (solo si la salida los tiene)
    const vence = this.vencimientoDe(item);
    const hayGarantia = this.tieneGarantia(item);
    if (vence || hayGarantia) {
      y += 1;
      const filasCaja: Array<[[string, string], [string, string]?]> = [];
      if (vence) {
        filasCaja.push([
          ['Préstamo', this.textoPrestamo(item)],
          ['Vence', `${vence.toLocaleDateString('es-PE')} ${vence.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: true })}`]
        ]);
      }
      if (hayGarantia) {
        filasCaja.push([['Valor de garantía', this.montoGarantia(item, 'total')], item?.garantia_nota ? ['Detalle', String(item.garantia_nota)] : undefined]);
      }
      const altoCaja = filasCaja.length * 5.2 + 3;
      asegurarEspacio(altoCaja + 4);
      doc.setDrawColor(251, 207, 213);
      doc.setFillColor(255, 245, 246);
      doc.setLineWidth(0.3);
      doc.roundedRect(M, y - 1, ANCHO - M * 2, altoCaja, 2, 2, 'FD');
      y += 3;
      filasCaja.forEach(f => par(f[0], f[1]));
      y += 1;
    }
    y += 3;

    // --- Tabla de cilindros ---
    // Sin título: solo se muestra la etiqueta del tipo de despacho (ej.: ASIGNACIÓN) cuando corresponde
    const tipoDespacho = this.etiquetaTipoDespacho(item);
    if (tipoDespacho) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      const anchoPill = doc.getTextWidth(tipoDespacho) + 6;
      const esAsig = tipoDespacho === 'ASIGNACIÓN';
      const esProv = tipoDespacho.includes('PROVEEDOR');
      doc.setFillColor(...(esAsig ? [255, 228, 232] : esProv ? [254, 243, 199] : [219, 234, 254]) as [number, number, number]);
      doc.roundedRect(M, y - 4.6, anchoPill, 6.4, 3, 3, 'F');
      doc.setTextColor(...(esAsig ? [190, 18, 60] : esProv ? [180, 83, 9] : [29, 78, 216]) as [number, number, number]);
      doc.text(tipoDespacho, M + 3, y - 0.2);
      doc.setTextColor(0, 0, 0);
      y += 6.5;
    }

    const encabezadoTabla = () => {
      doc.setFillColor(253, 232, 236);
      doc.rect(M, y - 4, ANCHO - M * 2, 6, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text('N°', M + 2, y);
      doc.text('Serie', M + 12, y);
      doc.text('Tipo de gas', M + 46, y);
      doc.text('Capacidad', M + 90, y);
      doc.text('Estado', M + 124, y);
      y += 5;
    };
    encabezadoTabla();

    doc.setFont('helvetica', 'normal');
    cilindros.forEach((c: any, i: number) => {
      if (y + 7 > 280) {
        doc.addPage();
        y = M;
        encabezadoTabla();
        doc.setFont('helvetica', 'normal');
      }
      doc.setFontSize(9);
      doc.text(String(i + 1), M + 2, y);
      doc.text(String(c?.numero_serie || '-'), M + 12, y);
      doc.text(String(c?.tipo_gas || '-').toUpperCase(), M + 46, y);
      doc.text(this.obtenerCapacidadCilindro(c), M + 90, y);
      doc.text(estadoTxt, M + 124, y);
      y += 5;
    });
    y += 1;

    asegurarEspacio(14);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.3);
    doc.line(M, y, ANCHO - M, y);
    y += 5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(`TOTAL (${cilindros.length})`, M, y);
    y += 5;

    // --- Observación ---
    if (item.observacion) {
      y += 3;
      const lineas: string[] = doc.splitTextToSize(`Observación: ${item.observacion}`, ANCHO - M * 2);
      asegurarEspacio(lineas.length * 5 + 4);
      doc.setFont('helvetica', 'italic');
      doc.text(lineas, M, y);
      y += lineas.length * 5;
    }

    // --- Firmas ---
    asegurarEspacio(42);
    y += 18;
    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.3);
    doc.line(M + 6, y, M + 78, y);
    doc.line(ANCHO - M - 78, y, ANCHO - M - 6, y);

    // Firmas digitales (si ya firmaron), encima de cada línea: quien entrega (izquierda) y cliente (derecha)
    const firmaEnt = this.firmaDe(item, 'ENTREGA');
    const firmaImg = this.firmaDe(item, 'CLIENTE');
    try {
      if (firmaEnt) doc.addImage(firmaEnt, 'PNG', M + 42 - 20, y - 17, 40, 16);
      if (firmaImg) doc.addImage(firmaImg, 'PNG', ANCHO - M - 42 - 20, y - 17, 40, 16);
    } catch (e) {
      console.error('No se pudo incluir la firma en el PDF', e);
    }
    y += 5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('ENTREGADO POR', M + 42, y, { align: 'center' });
    doc.text('RECIBIDO CONFORME (CLIENTE)', ANCHO - M - 42, y, { align: 'center' });
    y += 5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    // Nombre de quien entrega (usuario) y del cliente que recibe, bajo cada firma
    const lineasEntrega: string[] = doc.splitTextToSize(usuario, 74).slice(0, 2);
    const lineasCliente: string[] = doc.splitTextToSize(this.obtenerNombreEntidad(item), 74).slice(0, 2);
    doc.text(lineasEntrega, M + 42, y, { align: 'center' });
    doc.text(lineasCliente, ANCHO - M - 42, y, { align: 'center' });
    y += (Math.max(lineasEntrega.length, lineasCliente.length) - 1) * 3.5;
    if (clienteDoc && clienteDoc !== '-') {
      y += 3.5;
      doc.text(clienteDoc, ANCHO - M - 42, y, { align: 'center' });
    }
    const fechaFirmaCli = this.firmaFechaDe(item, 'CLIENTE');
    const fechaFirmaEnt = this.firmaFechaDe(item, 'ENTREGA');
    if ((firmaImg && fechaFirmaCli) || (firmaEnt && fechaFirmaEnt)) {
      y += 4;
      doc.setFontSize(7);
      const textoFirma = (d: Date) =>
        `Firmado digitalmente el ${d.toLocaleDateString('es-PE')} ${d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: true })}`;
      if (firmaEnt && fechaFirmaEnt) doc.text(textoFirma(fechaFirmaEnt), M + 42, y, { align: 'center' });
      if (firmaImg && fechaFirmaCli) doc.text(textoFirma(fechaFirmaCli), ANCHO - M - 42, y, { align: 'center' });
    }

    // --- Aviso final: los comprobantes son internos ---
    asegurarEspacio(12);
    y += 9;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(255, 0, 0);
    doc.text('Documento sin valor tributario.', M, y);
    doc.setTextColor(0, 0, 0);

    return { doc, numero };
  }

  // Carga el logo de la empresa como imagen para el PDF
  private cargarLogo(): Promise<{ dataUrl: string; w: number; h: number } | null> {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          canvas.getContext('2d')!.drawImage(img, 0, 0);
          resolve({ dataUrl: canvas.toDataURL('image/png'), w: img.naturalWidth, h: img.naturalHeight });
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = 'assets/icon/logo_ele.png';
    });
  }

  // Estado con el que salió el cilindro, en texto legible
  private formatearEstadoSalida(valor: any): string {
    const v = String(valor || '').trim().toUpperCase();
    if (!v) return '-';
    const nombres: { [k: string]: string } = {
      'LLENO': 'LLENO',
      'VACIO': 'VACÍO',
      'P.H.': 'PRUEBA HIDROSTÁTICA (P.H.)',
      'CAMBIO_VALVULA': 'CAMBIO DE VÁLVULA'
    };
    return nombres[v] || v.replace(/_/g, ' ');
  }

  verDetalle(item: any) {
    this.itemSeleccionado = item;
    this.nombreEntregaDetalle = '';
    this.modalDetalleAbierto = true;

    // El nombre del usuario puede requerir una consulta: se carga sin bloquear la apertura del detalle
    this.nombreEntrega(item).then(nombre => {
      if (this.itemSeleccionado === item) {
        this.nombreEntregaDetalle = nombre;
        this.cdRef.detectChanges();
      }
    });
  }

  cerrarDetalle() {
    this.modalDetalleAbierto = false;
    this.itemSeleccionado = null;
  }

  // --- Editar: abre el formulario completo de Salida con este registro cargado ---
  abrirEditar(item: any, event?: Event) {
    event?.stopPropagation();
    if (!item?.id) return;

    this.router.navigate(['/salida'], { queryParams: { editar: item.id } });
  }

  // --- Eliminar (dos pasos de confirmación) ---
  async confirmarEliminar(item: any, event: Event) {
    event.stopPropagation();

    // Candado de seguridad: aunque el botón esté oculto para los demás
    // usuarios, esto bloquea la acción igual si se llegara a invocar.
    if (!this.puedeEliminar) {
      await this.mostrarAlerta('Sin permiso', 'Solo un usuario autorizado puede eliminar registros de salida.');
      return;
    }

    // Paso 1: primera pregunta
    const primeraAlerta = await this.alertController.create({
      header: 'Eliminar registro',
      message: '¿Estás seguro de eliminar este registro de salida?',
      buttons: [
        { text: 'No', role: 'cancel' },
        {
          text: 'Sí',
          handler: () => this.confirmarEliminarPasoFinal(item)
        }
      ]
    });

    await primeraAlerta.present();
  }

  // Paso 2: confirmación final, antes de borrar de verdad
  private async confirmarEliminarPasoFinal(item: any) {
    const segundaAlerta = await this.alertController.create({
      header: 'Confirmar eliminación',
      message: 'Esta acción no se puede deshacer. ¿Confirmas que deseas eliminar definitivamente este registro de salida?',
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        {
          text: 'Eliminar',
          role: 'destructive',
          handler: () => this.eliminarSalida(item)
        }
      ]
    });

    await segundaAlerta.present();
  }

  async eliminarSalida(item: any) {
    try {
      const { error } = await this.supabaseService.supabase
        .from('salida_cilindros')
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

  private async actualizarDatosCilindros(
    salidas: any[]
  ): Promise<any[]> {
    const series = new Set<string>();

    for (const salida of salidas) {
      const cilindros = Array.isArray(salida?.cilindros_egresados)
        ? salida.cilindros_egresados
        : [];

      for (const cil of cilindros) {
        if (cil?.numero_serie) {
          series.add(String(cil.numero_serie).trim());
        }
      }
    }

    if (series.size === 0) {
      return salidas;
    }

    const { data, error } = await this.supabaseService.supabase
      .from('cilindros')
      .select('numero_serie, contenido, unidad_medida')
      .in('numero_serie', Array.from(series));

    if (error) {
      console.error(
        'Error al actualizar los datos de los cilindros:',
        error
      );

      return salidas;
    }

    const normalizarSerie = (serie: any): string =>
      String(serie ?? '').trim().toUpperCase();

    const mapa = new Map<string, any>();

    (data || []).forEach((cil: any) => {
      mapa.set(normalizarSerie(cil.numero_serie), cil);
    });

    return salidas.map((salida: any) => ({
      ...salida,

      cilindros_egresados: (
        Array.isArray(salida.cilindros_egresados)
          ? salida.cilindros_egresados
          : []
      ).map((cil: any) => {
        const actual = mapa.get(
          normalizarSerie(cil.numero_serie)
        );

        if (!actual) {
          return cil;
        }

        return {
          ...cil,
          contenido: actual.contenido,
          unidad_medida: actual.unidad_medida
        };
      })
    }));
  }

  /**
   * Devuelve el contenido y la unidad registrados.
   * Si no hay contenido, no muestra nada.
   * No inventa unidades ni valores predeterminados.
   */
  obtenerCapacidadCilindro(cil: any): string {
    if (
      !cil ||
      cil.contenido === null ||
      cil.contenido === undefined ||
      String(cil.contenido).trim() === ''
    ) {
      return 'N/A';
    }

    const contenido = String(cil.contenido).trim();
    const unidad = String(cil.unidad_medida ?? '').trim();

    return unidad ? `${contenido} ${unidad}` : contenido;
  }


}