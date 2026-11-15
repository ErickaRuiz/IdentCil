import { Component, OnInit, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NavController, AlertController, ToastController } from '@ionic/angular';
import { SupabaseService } from '../services/supabase';
import { cargarEstados, estaDentro, haSalido, normalizarSerie, EstadoCilindro } from '../services/cilindro-estado';
import {
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonButton,
  IonIcon,
  IonContent,
  IonFooter,
  IonSearchbar,
  IonModal,
  IonSpinner
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { jsPDF } from 'jspdf';
import {
  arrowBackOutline,
  personOutline,
  searchOutline,
  checkmarkCircle,
  checkmarkCircleOutline,
  ellipseOutline,
  flaskOutline,
  cartOutline,
  businessOutline,
  locationOutline,
  alertCircleOutline,
  cardOutline,
  chevronForwardOutline,
  cubeOutline,
  closeOutline,
  receiptOutline,
  downloadOutline,
  eyeOutline,
  timeOutline,
  cashOutline,
  printOutline,
  peopleOutline,
  calendarOutline
} from 'ionicons/icons';

interface CilindroVenta {
  id: number;
  numeroSerie: string;
  tipoGas: string;
  capacidad: string;
  capValor: string;        // cantidad de la capacidad (para la columna Capacidad)
  um: string;              // unidad de medida (U.M)
  almacen: string;         // almacén donde está el cilindro
  almacenId: number | null;
  marca: string;
  propietarioId: number | null;
  propietario: string;
  propietarioDocTipo: string;
  propietarioDocNum: string;
  phInfo: { estado: 'vencida' | 'critica' | 'proxima' | 'vigente'; texto: string; fechaVenc: string } | null;
  esElectrametal: boolean;
  ubicacion: string;
  prestado: boolean;       // está fuera de planta: no se puede vender hasta que lo recojan
  seleccionado: boolean;
  precio: number | null;   // precio de venta que saldrá en el comprobante
}

/** Una fila del historial de ventas (un cilindro vendido). */
interface VentaHistorial {
  id: any;
  ventaKey: string;        // agrupa los cilindros de una misma venta
  vendedor: string;        // nombre de quien hizo la venta (sin correo)
  serie: string;
  gas: string;
  capacidad: string;
  capValor: string;
  um: string;
  almacen: string;
  comprador: string;
  compradorDoc: string;
  propietarioAnterior: string;   // quien era el dueño justo antes de esta venta
  trayectoria: string[];         // todos los dueños de la serie, del primero al actual
  fecha: Date | null;
  precio: number | null;
}

/** Un paso en la cadena de propietarios de una serie. */
interface PasoPropietario {
  nombre: string;
  documento: string;
  fecha: Date | null;      // null = propietario original
  precio: number | null;
  vendedor: string;
  actual: boolean;
}

/** Datos de la última venta, para armar el comprobante. */
interface VentaRealizada {
  codigo: string;
  fecha: Date;
  compradorNombre: string;
  compradorDoc: string;
  vendedor: string;
  items: { serie: string; gas: string; capacidad: string; capValor: string; um: string; almacen: string; precio: number | null }[];
  total: number;
}

interface AlmacenVenta {
  id: number;
  nombre: string;
}

interface ClienteComprador {
  id: number;
  nombre: string;
  tipoDocumento: string;
  numDocumento: string;
}

@Component({
  selector: 'app-venta-cilindros',
  templateUrl: './venta_cilindros.html',
  styleUrls: ['./venta_cilindros.scss'],
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonIcon,
    IonContent,
    IonFooter,
    IonSearchbar,
    IonModal,
    IonSpinner
  ]
})
export class VentaCilindrosPage implements OnInit {

  cargando = false;
  vendiendo = false;

  // Cilindros
  filtro = '';
  todos: CilindroVenta[] = [];
  cilindrosFiltrados: CilindroVenta[] = [];

  // Comprador
  compradores: ClienteComprador[] = [];
  compradoresFiltrados: ClienteComprador[] = [];
  filtroComprador = '';
  modalCompradorAbierto = false;
  comprador: ClienteComprador | null = null;

  // Almacén desde el que se vende (se elige antes de vender)
  almacenes: AlmacenVenta[] = [];
  almacenVenta: AlmacenVenta | null = null;
  modalAlmacenAbierto = false;

  // Vista: vender cilindros o ver el historial de ventas
  vista: 'vender' | 'historial' = 'vender';
  historial: VentaHistorial[] = [];
  ventasFiltradas: VentaHistorial[] = [];
  errorHistorial = '';
  fechaDesde = '';   // YYYY-MM-DD (calendario)
  fechaHasta = '';

  // Historial de propietarios de una serie
  modalDuenosAbierto = false;
  duenosSerie = '';
  duenosPasos: PasoPropietario[] = [];

  // Comprobante de la última venta
  ultimaVenta: VentaRealizada | null = null;
  ventaVista: VentaRealizada | null = null;   // venta que se muestra en el modal (última o del historial)
  modalComprobanteAbierto = false;

  constructor(
    private supabaseService: SupabaseService,
    private navCtrl: NavController,
    private alertCtrl: AlertController,
    private toastCtrl: ToastController,
    private cdRef: ChangeDetectorRef
  ) {
    addIcons({
      arrowBackOutline,
      personOutline,
      searchOutline,
      checkmarkCircle,
      checkmarkCircleOutline,
      ellipseOutline,
      flaskOutline,
      cartOutline,
      businessOutline,
      locationOutline,
      alertCircleOutline,
      cardOutline,
      chevronForwardOutline,
      cubeOutline,
      closeOutline,
      receiptOutline,
      downloadOutline,
      eyeOutline,
      timeOutline,
      cashOutline,
      printOutline,
      peopleOutline,
      calendarOutline
    });
  }

  ngOnInit() {
    this.cargarDatos();
  }

  ionViewWillEnter() {
    this.cargarDatos();
  }

  regresar() {
    this.navCtrl.back();
  }

  get seleccionados(): CilindroVenta[] {
    return this.todos.filter(c => c.seleccionado);
  }

  /** Precio válido de un cilindro (null si no se escribió). */
  private precioDe(c: CilindroVenta): number | null {
    const n = Number(c.precio);
    return c.precio != null && !isNaN(n) && n >= 0 ? n : null;
  }

  get totalSeleccionado(): number {
    return this.seleccionados.reduce((s, c) => s + (this.precioDe(c) || 0), 0);
  }

  // ===== CARGA =====

  async cargarDatos() {
    this.cargando = true;
    this.cdRef.detectChanges();

    try {
      const sb = this.supabaseService.supabase;

      const [cilRes, cliRes, almRes, estados] = await Promise.all([
        sb.from('cilindros')
          .select('*, clientes ( nombre_razon_social, tipo_documento, num_documento )')
          .order('numero_serie', { ascending: true }),
        sb.from('clientes')
          .select('id, nombre_razon_social, tipo_documento, num_documento')
          .order('nombre_razon_social', { ascending: true }),
        sb.from('almacenes').select('id, nombre'),
        cargarEstados(sb).catch((err: any) => {
          console.error('Error al calcular el estado de los cilindros:', err);
          return new Map<string, EstadoCilindro>();
        })
      ]);

      if (cilRes.error) {
        console.error('Error al cargar cilindros:', cilRes.error);
        this.todos = [];
        this.aplicarFiltro();
        return;
      }

      this.compradores = (cliRes.data || []).map((c: any) => ({
        id: c.id,
        nombre: (c.nombre_razon_social || 'SIN NOMBRE').toUpperCase(),
        tipoDocumento: c.tipo_documento || 'DOC',
        numDocumento: c.num_documento || '-'
      }));
      this.filtrarCompradoresLista();

      const almacenes: { [id: number]: string } = {};
      (almRes.data || []).forEach((a: any) => { almacenes[a.id] = a.nombre; });
      this.almacenes = (almRes.data || []).map((a: any) => ({ id: a.id, nombre: String(a.nombre || `Almacén #${a.id}`) }));
      if (this.almacenVenta) {
        this.almacenVenta = this.almacenes.find(a => a.id === this.almacenVenta!.id) || null;
      }

      // Se conservan las selecciones que sigan existiendo tras recargar
      const marcados = new Set(this.seleccionados.map(c => c.id));
      const preciosPrevios = new Map<number, number | null>(this.todos.map(c => [c.id, c.precio] as [number, number | null]));

      this.todos = (cilRes.data || []).map((c: any) => {
        const est = estados.get(normalizarSerie(c.numero_serie));
        const propietario = (c.clientes?.nombre_razon_social || 'SIN PROPIETARIO').toUpperCase();
        const prestado = !!est && !estaDentro(est) && haSalido(est);

        let ubicacion = 'Sin movimientos registrados';
        let almacenNombre = '-';
        let almacenId: number | null = null;
        if (est && estaDentro(est)) {
          const alm = est.almacenId ? (almacenes[est.almacenId] || `Almacén #${est.almacenId}`) : 'almacén';
          ubicacion = `En almacén: ${alm}`;
          almacenNombre = alm;
          almacenId = est.almacenId ? Number(est.almacenId) : null;
        } else if (!est && c.almacen_id) {
          // Sin movimientos: se usa el almacén con el que se registró el cilindro
          almacenId = Number(c.almacen_id);
          almacenNombre = almacenes[almacenId] || `Almacén #${almacenId}`;
          ubicacion = `En almacén: ${almacenNombre}`;
        } else if (prestado) {
          ubicacion = `Prestado${est?.destino ? ': ' + est.destino : ''}`;
        }

        return {
          id: c.id,
          numeroSerie: c.numero_serie || 'SIN SERIE',
          tipoGas: c.tipo_gas || 'NO ESPECIFICADO',
          capacidad: this.textoCapacidad(c),
          capValor: this.capacidadPartes(c).valor,
          um: this.capacidadPartes(c).um,
          almacen: almacenNombre,
          almacenId,
          marca: c.marca || 'N/A',
          propietarioId: c.cliente_id || null,
          propietario,
          propietarioDocTipo: c.clientes?.tipo_documento || 'DOC',
          propietarioDocNum: c.clientes?.num_documento || '-',
          phInfo: this.calcularPH(c.anio_fabricacion || c.anioFabricacion, c.ph),
          esElectrametal: propietario.includes('ELECTRAMETAL'),
          ubicacion,
          prestado,
          seleccionado: marcados.has(c.id) && !prestado,
          precio: marcados.has(c.id) && !prestado ? (preciosPrevios.get(c.id) ?? null) : null
        } as CilindroVenta;
      });

      await this.cargarHistorial();
      this.aplicarFiltro();
    } catch (err) {
      console.error('Error inesperado al cargar datos de venta:', err);
    } finally {
      this.cargando = false;
      this.cdRef.detectChanges();
    }
  }

  /** Capacidad según el registro: ACETILENO en kg (contenido), el resto en litros. */
  private textoCapacidad(c: any): string {
    const p = this.capacidadPartes(c);
    return p.um ? `${p.valor} ${p.um}` : p.valor;
  }

  /** Capacidad separada en cantidad y unidad de medida (columnas Capacidad y U.M). */
  private capacidadPartes(c: any): { valor: string; um: string } {
    const esAcetileno = (c.tipo_gas || '').toString().toUpperCase().includes('ACETILENO');
    if (esAcetileno) return c.contenido ? { valor: String(c.contenido), um: 'kg' } : { valor: 'N/A', um: '' };
    if (c.litros) return { valor: String(c.litros), um: 'L' };
    return c.contenido ? { valor: String(c.contenido), um: 'kg' } : { valor: 'N/A', um: '' };
  }

  // ===== FILTROS =====

  filtrarCilindros(event: any) {
    this.filtro = (event?.detail?.value || '').toString();
    this.aplicarFiltro();
  }

  private aplicarFiltro() {
    const t = this.filtro.toLowerCase().trim();
    this.cilindrosFiltrados = this.todos.filter(c => {
      // Solo se pueden vender cilindros cuya propiedad es de ELECTRAMETAL
      if (!c.esElectrametal) return false;
      // Solo los cilindros que están en el almacén desde el que se vende
      if (this.almacenVenta && c.almacenId !== this.almacenVenta.id) return false;
      if (!t) return true;
      return c.numeroSerie.toLowerCase().includes(t) ||
        c.tipoGas.toLowerCase().includes(t) ||
        c.propietario.toLowerCase().includes(t);
    });

    // Rango de fechas del calendario (día completo, hora local)
    const desde = this.fechaDesde ? new Date(`${this.fechaDesde}T00:00:00`).getTime() : null;
    const hasta = this.fechaHasta ? new Date(`${this.fechaHasta}T23:59:59.999`).getTime() : null;

    this.ventasFiltradas = this.historial.filter(v => {
      if (desde !== null || hasta !== null) {
        const f = v.fecha?.getTime();
        if (f === undefined) return false;
        if (desde !== null && f < desde) return false;
        if (hasta !== null && f > hasta) return false;
      }
      if (!t) return true;
      return v.serie.toLowerCase().includes(t) ||
        v.gas.toLowerCase().includes(t) ||
        v.comprador.toLowerCase().includes(t) ||
        v.compradorDoc.toLowerCase().includes(t) ||
        v.trayectoria.some(n => n.toLowerCase().includes(t));
    });

    this.cdRef.detectChanges();
  }

  cambiarFechas() {
    // Si "desde" quedó después de "hasta", se acomodan para no dejar el rango vacío
    if (this.fechaDesde && this.fechaHasta && this.fechaDesde > this.fechaHasta) {
      [this.fechaDesde, this.fechaHasta] = [this.fechaHasta, this.fechaDesde];
    }
    this.aplicarFiltro();
  }

  limpiarFechas() {
    this.fechaDesde = '';
    this.fechaHasta = '';
    this.aplicarFiltro();
  }

  cambiarVista(vista: 'vender' | 'historial') {
    this.vista = vista;
    this.aplicarFiltro();
  }

  get totalHistorial(): number {
    return this.ventasFiltradas.reduce((s, v) => s + (v.precio || 0), 0);
  }

  /** Lee las ventas guardadas (ventas_cilindros) y las cruza con cilindros y clientes. */
  private async cargarHistorial() {
    this.errorHistorial = '';
    try {
      const { data, error } = await this.supabaseService.supabase
        .from('ventas_cilindros')
        .select('*');

      if (error) {
        console.warn('No se pudo leer ventas_cilindros:', error);
        this.errorHistorial = 'No se pudo leer el historial de ventas. Revisa que exista la tabla ventas_cilindros.';
        this.historial = [];
        return;
      }

      const cilPorId = new Map<any, CilindroVenta>(this.todos.map(c => [c.id, c] as [any, CilindroVenta]));
      const cliPorId = new Map<any, ClienteComprador>(this.compradores.map(c => [c.id, c] as [any, ClienteComprador]));

      // Trayectoria de propietarios por cilindro: el primer dueño sale del
      // propietario anterior de la venta más antigua; luego cada comprador.
      const nombreDe = (id: any): string => id == null ? 'SIN PROPIETARIO' : (cliPorId.get(id)?.nombre || 'PROPIETARIO NO ENCONTRADO');
      const ventasPorCil = new Map<any, any[]>();
      (data || []).forEach((r: any) => {
        const k = r.cilindro_id ?? `serie:${r.numero_serie}`;
        if (!ventasPorCil.has(k)) ventasPorCil.set(k, []);
        ventasPorCil.get(k)!.push(r);
      });
      const tiempo = (r: any) => new Date(r.fecha || r.created_at || 0).getTime() || 0;
      const trayectorias = new Map<any, string[]>();
      ventasPorCil.forEach((filas, k) => {
        filas.sort((a, b) => tiempo(a) - tiempo(b));
        const cadena = [nombreDe(filas[0].propietario_anterior_id)];
        filas.forEach(f => cadena.push(nombreDe(f.cliente_id)));
        trayectorias.set(k, cadena);
      });

      this.historial = (data || []).map((r: any) => {
        const cil = cilPorId.get(r.cilindro_id);
        const cli = cliPorId.get(r.cliente_id);
        const kCil = r.cilindro_id ?? `serie:${r.numero_serie}`;
        const f = r.fecha || r.created_at;
        const fecha = f ? new Date(f) : null;
        return {
          id: r.id,
          ventaKey: `${r.fecha || r.created_at}|${r.cliente_id}`,
          vendedor: r.vendedor ? String(r.vendedor).toUpperCase() : '',
          serie: cil?.numeroSerie || r.numero_serie || 'SIN SERIE',
          gas: cil?.tipoGas || 'NO ESPECIFICADO',
          capacidad: cil?.capacidad || 'N/A',
          capValor: cil?.capValor || 'N/A',
          um: cil?.um || '',
          almacen: r.almacen_id != null
            ? (this.almacenes.find(a => a.id === Number(r.almacen_id))?.nombre || `Almacén #${r.almacen_id}`)
            : (cil?.almacen || '-'),
          comprador: cli?.nombre || 'CLIENTE NO ENCONTRADO',
          compradorDoc: cli ? `${cli.tipoDocumento}: ${cli.numDocumento}` : '-',
          propietarioAnterior: nombreDe(r.propietario_anterior_id),
          trayectoria: trayectorias.get(kCil) || [],
          fecha: fecha && !isNaN(fecha.getTime()) ? fecha : null,
          precio: r.precio != null && !isNaN(Number(r.precio)) ? Number(r.precio) : null
        } as VentaHistorial;
      }).sort((a: VentaHistorial, b: VentaHistorial) => (b.fecha?.getTime() || 0) - (a.fecha?.getTime() || 0));
    } catch (err) {
      console.error('Error al cargar el historial de ventas:', err);
      this.errorHistorial = 'Error inesperado al cargar el historial de ventas.';
      this.historial = [];
    }
  }

  obtenerClaseGas(tipoGas: string | null | undefined): string {
    if (!tipoGas) return '';
    const gas = tipoGas.toUpperCase();

    if (gas.includes('OXÍGENO') || gas.includes('OXIGENO')) return 'gas-oxigeno';
    if (gas.includes('ACETILENO')) return 'gas-acetileno';
    if (gas.includes('MEZCLA') || gas.includes('ESTARGOR') || gas.includes('ARGÓN') || gas.includes('ARGON')) return 'gas-estargor';
    if (gas.includes('NITRÓGENO') || gas.includes('NITROGENO')) return 'gas-nitrogeno';
    if (gas.includes('DIÓXIDO') || gas.includes('DIOXIDO') || gas.includes('CO2')) return 'gas-co2';

    return '';
  }

  // ===== PRUEBA HIDROSTÁTICA (misma lógica que el listado de cilindros) =====

  // Calcula cuánto falta (o cuánto lleva vencida) la prueba hidrostática.
  // Usa el año de fabricación (ej. "08/2020") + los años del PH (ej. "CADA 10 AÑOS PH").
  // Si el PH no indica años, asume 10.
  private calcularPH(anioFab: any, ph: any): {
    estado: 'vencida' | 'critica' | 'proxima' | 'vigente';
    texto: string;
    fechaVenc: string;
  } | null {
    if (!anioFab) return null;

    const txtFab = String(anioFab).trim();
    let mes = 1;
    let anio = 0;

    // Formatos aceptados: MM/YYYY, MM-YYYY, YYYY-MM, YYYY/MM, YYYY
    let m = txtFab.match(/^(\d{1,2})\s*[\/\-]\s*(\d{4})$/);
    if (m) {
      mes = parseInt(m[1], 10);
      anio = parseInt(m[2], 10);
    } else {
      m = txtFab.match(/^(\d{4})\s*[\/\-]\s*(\d{1,2})$/);
      if (m) {
        anio = parseInt(m[1], 10);
        mes = parseInt(m[2], 10);
      } else {
        m = txtFab.match(/^(\d{4})$/);
        if (m) anio = parseInt(m[1], 10);
      }
    }

    if (!anio || mes < 1 || mes > 12) return null;

    const matchAnios = String(ph || '').match(/(\d+)\s*A[ÑN]OS?/i);
    const aniosPH = matchAnios ? parseInt(matchAnios[1], 10) : 10;

    // Vence el último día del mes de fabricación + años del PH
    const venc = new Date(anio + aniosPH, mes, 0);
    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);

    const fechaVenc = `${String(venc.getMonth() + 1).padStart(2, '0')}/${venc.getFullYear()}`;
    const vencida = venc.getTime() < hoy.getTime();

    // Diferencia en años / meses / días
    const desde = vencida ? venc : hoy;
    const hasta = vencida ? hoy : venc;

    let meses = (hasta.getFullYear() - desde.getFullYear()) * 12 + (hasta.getMonth() - desde.getMonth());
    if (hasta.getDate() < desde.getDate()) meses--;
    const ref = new Date(desde.getFullYear(), desde.getMonth() + meses, desde.getDate());
    const dias = Math.round((hasta.getTime() - ref.getTime()) / 86400000);

    const anios = Math.floor(meses / 12);
    const mesesRest = meses % 12;

    const partes: string[] = [];
    if (anios > 0) partes.push(`${anios} ${anios === 1 ? 'año' : 'años'}`);
    if (mesesRest > 0) partes.push(`${mesesRest} ${mesesRest === 1 ? 'mes' : 'meses'}`);
    if (anios === 0 && mesesRest < 3 && dias > 0) partes.push(`${dias} ${dias === 1 ? 'día' : 'días'}`);
    const duracion = partes.length ? partes.join(' y ') : 'menos de 1 día';

    if (vencida) {
      return { estado: 'vencida', texto: `PH VENCIDA hace ${duracion}`, fechaVenc };
    }

    let estado: 'critica' | 'proxima' | 'vigente' = 'vigente';
    if (meses < 3) estado = 'critica';
    else if (meses < 12) estado = 'proxima';

    return { estado, texto: `Faltan ${duracion} para la PH`, fechaVenc };
  }

  // ===== SELECCIÓN =====

  alternar(c: CilindroVenta) {
    // Primero se elige el comprador; sin comprador no se puede seleccionar ningún cilindro
    if (!this.comprador) {
      this.mostrarToast('Primero elige el cliente comprador.', 'warning');
      return;
    }
    if (!this.almacenVenta) {
      this.mostrarToast('Primero elige el almacén desde el que se vende.', 'warning');
      return;
    }
    if (c.prestado) {
      this.mostrarToast('Este cilindro está prestado. Recójalo antes de venderlo.', 'warning');
      return;
    }
    c.seleccionado = !c.seleccionado;
  }

  // ===== HISTORIAL DE PROPIETARIOS =====

  /** Serie que coincide exactamente con lo escrito en el buscador (para mostrar el botón arriba). */
  get serieBuscada(): string | null {
    const t = this.filtro.trim().toLowerCase();
    if (!t) return null;
    const h = this.historial.find(x => x.serie.toLowerCase() === t);
    return h ? h.serie : null;
  }

  verPropietariosSerie(serie: string) {
    const ventas = this.historial
      .filter(h => h.serie === serie)
      .sort((a, b) => (a.fecha?.getTime() || 0) - (b.fecha?.getTime() || 0));
    if (ventas.length === 0) return;

    const pasos: PasoPropietario[] = [{
      nombre: ventas[0].propietarioAnterior,
      documento: '',
      fecha: null,
      precio: null,
      vendedor: '',
      actual: false
    }];
    ventas.forEach(v => pasos.push({
      nombre: v.comprador,
      documento: v.compradorDoc,
      fecha: v.fecha,
      precio: v.precio,
      vendedor: v.vendedor,
      actual: false
    }));
    pasos[pasos.length - 1].actual = true;

    this.duenosSerie = serie;
    this.duenosPasos = pasos;
    this.modalDuenosAbierto = true;
  }

  cerrarPropietarios() {
    this.modalDuenosAbierto = false;
  }

  // ===== COMPRADOR =====

  abrirModalComprador() {
    this.filtroComprador = '';
    this.filtrarCompradoresLista();
    this.modalCompradorAbierto = true;
  }

  cerrarModalComprador() {
    this.modalCompradorAbierto = false;
  }

  filtrarCompradores(event: any) {
    this.filtroComprador = (event?.detail?.value || '').toString();
    this.filtrarCompradoresLista();
  }

  private filtrarCompradoresLista() {
    const t = this.filtroComprador.toLowerCase().trim();
    this.compradoresFiltrados = !t
      ? [...this.compradores]
      : this.compradores.filter(c =>
          c.nombre.toLowerCase().includes(t) || c.numDocumento.toLowerCase().includes(t));
  }

  elegirComprador(c: ClienteComprador) {
    this.comprador = c;
    this.cerrarModalComprador();
  }

  // ===== ALMACÉN DE VENTA =====

  abrirModalAlmacen() {
    this.modalAlmacenAbierto = true;
  }

  cerrarModalAlmacen() {
    this.modalAlmacenAbierto = false;
  }

  elegirAlmacen(a: AlmacenVenta) {
    this.almacenVenta = a;
    // Se quitan las selecciones de cilindros que no estén en este almacén
    this.todos.forEach(c => {
      if (c.almacenId !== a.id) { c.seleccionado = false; c.precio = null; }
    });
    this.cerrarModalAlmacen();
    this.aplicarFiltro();
  }

  // ===== VENTA =====

  async registrarVenta() {
    const sel = this.seleccionados;

    if (!this.comprador) {
      this.mostrarToast('Elige primero el cliente comprador.', 'warning');
      return;
    }
    if (!this.almacenVenta) {
      this.mostrarToast('Elige primero el almacén desde el que se vende.', 'warning');
      return;
    }
    if (sel.length === 0) {
      this.mostrarToast('Selecciona al menos un cilindro.', 'warning');
      return;
    }
    const yaEsSuyo = sel.filter(c => c.propietarioId === this.comprador!.id);
    if (yaEsSuyo.length > 0) {
      this.mostrarToast(`${yaEsSuyo[0].numeroSerie} ya es propiedad de ${this.comprador.nombre}.`, 'warning');
      return;
    }

    const alerta = await this.alertCtrl.create({
      header: 'Confirmar venta',
      message: `${sel.length} cilindro${sel.length === 1 ? '' : 's'} pasará${sel.length === 1 ? '' : 'n'} a ser propiedad de ${this.comprador.nombre} y saldrá${sel.length === 1 ? '' : 'n'} del registro de su propietario actual.`,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Vender', role: 'confirm' }
      ]
    });
    await alerta.present();
    const { role } = await alerta.onDidDismiss();
    if (role !== 'confirm') return;

    this.vendiendo = true;
    this.cdRef.detectChanges();

    try {
      const sb = this.supabaseService.supabase;
      const ids = sel.map(c => c.id);

      // 1) Cambio de propietario: el cilindro deja de ser de ELECTRAMETAL
      const { data: actualizados, error: errUpd } = await sb
        .from('cilindros')
        .update({ cliente_id: this.comprador.id })
        .in('id', ids)
        .select('id');

      if (errUpd) {
        console.error('Error al cambiar de propietario:', errUpd);
        this.mostrarToast('No se pudo registrar la venta: ' + errUpd.message, 'danger');
        return;
      }
      if ((actualizados || []).length !== ids.length) {
        this.mostrarToast('Algunos cilindros no se pudieron actualizar. Revisa la lista.', 'warning');
      }

      // 2) Constancia de la venta (propietario anterior y comprador)
      const vendedor = await this.obtenerPerfil();   // solo el nombre, nunca el correo
      const ahora = new Date().toISOString();
      const filas = sel.map(c => ({
        cilindro_id: c.id,
        numero_serie: c.numeroSerie,
        cliente_id: this.comprador!.id,
        propietario_anterior_id: c.propietarioId,
        almacen_id: this.almacenVenta!.id,
        precio: this.precioDe(c),
        fecha: ahora,
        vendedor
      }));
      let avisoColumna = false;
      let { error: errVenta } = await sb.from('ventas_cilindros').insert(filas);
      if (errVenta && /vendedor|almacen_id/i.test(errVenta.message || '')) {
        // Falta alguna columna: se guarda igual la constancia sin ese dato
        const quitar: string[] = [];
        if (/vendedor/i.test(errVenta.message || '')) quitar.push('vendedor');
        if (/almacen_id/i.test(errVenta.message || '')) quitar.push('almacen_id');
        const reducidas = filas.map((f: any) => {
          const copia = { ...f };
          quitar.forEach(k => delete copia[k]);
          return copia;
        });
        ({ error: errVenta } = await sb.from('ventas_cilindros').insert(reducidas));
        if (!errVenta) {
          avisoColumna = true;
          this.mostrarToast(`Venta guardada, pero falta la columna ${quitar.map(q => '"' + q + '"').join(' y ')} en ventas_cilindros.`, 'warning');
        }
      }
      if (errVenta) {
        console.warn('No se pudo guardar la constancia en ventas_cilindros:', errVenta);
        this.mostrarToast('Venta hecha, pero no se guardó la constancia (falta la tabla ventas_cilindros).', 'warning');
      } else if (!avisoColumna) {
        this.mostrarToast(`Venta registrada: ${ids.length} cilindro${ids.length === 1 ? '' : 's'} a ${this.comprador.nombre}.`, 'success');
      }

      // 3) Comprobante de venta (se arma antes de limpiar la selección)
      const fechaVenta = new Date();
      const p2 = (n: number) => String(n).padStart(2, '0');
      this.ultimaVenta = {
        codigo: `V-${fechaVenta.getFullYear()}${p2(fechaVenta.getMonth() + 1)}${p2(fechaVenta.getDate())}-${p2(fechaVenta.getHours())}${p2(fechaVenta.getMinutes())}${p2(fechaVenta.getSeconds())}`,
        fecha: fechaVenta,
        compradorNombre: this.comprador.nombre,
        compradorDoc: `${this.comprador.tipoDocumento}: ${this.comprador.numDocumento}`,
        vendedor,
        items: sel.map(c => ({ serie: c.numeroSerie, gas: c.tipoGas, capacidad: c.capacidad, capValor: c.capValor, um: c.um, almacen: this.almacenVenta!.nombre, precio: this.precioDe(c) })),
        total: sel.reduce((s, c) => s + (this.precioDe(c) || 0), 0)
      };

      this.todos.forEach(c => { c.seleccionado = false; c.precio = null; });
      await this.cargarDatos();
    } catch (err: any) {
      console.error('Error inesperado al registrar la venta:', err);
      this.mostrarToast('Error inesperado: ' + (err?.message || err), 'danger');
    } finally {
      this.vendiendo = false;
      this.cdRef.detectChanges();
    }
  }

  // ===== COMPROBANTE DE VENTA =====

  abrirComprobante() {
    if (this.ultimaVenta) {
      this.ventaVista = this.ultimaVenta;
      this.modalComprobanteAbierto = true;
    }
  }

  cerrarComprobante() {
    this.modalComprobanteAbierto = false;
  }

  cerrarAvisoVenta() {
    this.ultimaVenta = null;
  }

  private fmtPrecio(n: number | null): string {
    return n == null ? '-' : `S/ ${n.toFixed(2)}`;
  }

  /** Carga el logo de assets como imagen para incrustarlo en el PDF (null si falla). */
  private cargarLogo(): Promise<{ data: string, w: number, h: number } | null> {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          canvas.getContext('2d')!.drawImage(img, 0, 0);
          resolve({ data: canvas.toDataURL('image/png'), w: img.naturalWidth, h: img.naturalHeight });
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = 'assets/icon/logo_ele.png';
    });
  }

  /**
   * Nombre de quien hace la venta: el perfil de la cuenta con sesión iniciada,
   * igual que en Mi Perfil (user_metadata.nombre; respaldo: localStorage
   * "nombreUsuario"). Nunca se usa el correo.
   */
  private async obtenerPerfil(): Promise<string> {
    const nombreDe = (u: any): string => {
      const m = { ...(u?.app_metadata || {}), ...(u?.user_metadata || {}) };
      return m['nombre'] || m['nombres'] || m['full_name'] || m['name'] || '';
    };

    let nombre = '';
    try {
      const res: any = await this.supabaseService.getUser();
      nombre = nombreDe(res?.user_metadata ? res : res?.data?.user);
    } catch (e) {
      console.warn('getUser() del servicio falló:', e);
    }
    if (!nombre) {
      try {
        const { data } = await (this.supabaseService.supabase as any).auth.getUser();
        nombre = nombreDe(data?.user);
      } catch (e) {
        console.warn('auth.getUser() falló:', e);
      }
    }
    if (!nombre) nombre = localStorage.getItem('nombreUsuario') || '';

    nombre = String(nombre).trim();
    if (!nombre || nombre.includes('@')) return 'No identificado';
    return nombre.toUpperCase();
  }

  /** Botón "Descargar PDF" del modal. */
  async descargarComprobante() {
    if (this.ventaVista) await this.generarPdf(this.ventaVista, 'descargar');
  }

  /** Botón "Imprimir" del modal. */
  async imprimirComprobante() {
    if (this.ventaVista) await this.generarPdf(this.ventaVista, 'imprimir');
  }

  /** Botón "Ver" del historial: abre la vista previa de esa venta. */
  verDesdeHistorial(v: VentaHistorial) {
    this.ventaVista = this.armarVentaHistorial(v);
    this.modalComprobanteAbierto = true;
  }

  /** Arma la venta completa (todos los cilindros de la misma venta) desde el historial. */
  private armarVentaHistorial(v: VentaHistorial): VentaRealizada {
    const grupo = this.historial.filter(h => h.ventaKey === v.ventaKey);
    const f = v.fecha || new Date();
    const p2 = (n: number) => String(n).padStart(2, '0');
    return {
      codigo: `V-${f.getFullYear()}${p2(f.getMonth() + 1)}${p2(f.getDate())}-${p2(f.getHours())}${p2(f.getMinutes())}${p2(f.getSeconds())}`,
      fecha: f,
      compradorNombre: v.comprador,
      compradorDoc: v.compradorDoc,
      vendedor: v.vendedor,
      items: grupo.map(h => ({ serie: h.serie, gas: h.gas, capacidad: h.capacidad, capValor: h.capValor, um: h.um, almacen: h.almacen, precio: h.precio })),
      total: grupo.reduce((s, h) => s + (h.precio || 0), 0)
    };
  }

  private async pedirFormato(accion: 'descargar' | 'imprimir'): Promise<'a4' | 'ticket' | null> {
    const alerta = await this.alertCtrl.create({
      header: 'Formato del comprobante',
      inputs: [
        { type: 'radio', label: 'Ticket (80 mm)', value: 'ticket', checked: true },
        { type: 'radio', label: 'A4', value: 'a4' }
      ],
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: accion === 'imprimir' ? 'Imprimir' : 'Descargar', role: 'confirm' }
      ]
    });
    await alerta.present();
    const { role, data } = await alerta.onDidDismiss();
    if (role !== 'confirm') return null;
    return data?.values === 'a4' ? 'a4' : 'ticket';
  }

  private async generarPdf(v: VentaRealizada, accion: 'descargar' | 'imprimir') {
    const formato = await this.pedirFormato(accion);
    if (!formato) return;
    const logo = await this.cargarLogo();
    const doc = formato === 'a4' ? this.pdfA4(v, logo) : this.pdfTicket(v, logo);

    if (accion === 'descargar') {
      doc.save(`${formato === 'a4' ? 'comprobante' : 'ticket'}_${v.codigo}.pdf`);
    } else {
      this.imprimirDoc(doc);
    }
  }

  /** Abre el diálogo de impresión con el PDF generado. */
  private imprimirDoc(doc: jsPDF) {
    const url = String(doc.output('bloburl'));
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    iframe.src = url;
    iframe.onload = () => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {
        window.open(url, '_blank');
      }
    };
    document.body.appendChild(iframe);
    setTimeout(() => iframe.remove(), 120000);
  }

  private fmtFecha(d: Date): string {
    return `${d.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric' })} ${d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: true })}`;
  }

  // ----- TICKET 80 mm (la altura se ajusta al contenido) -----
  private pdfTicket(v: VentaRealizada, logo: { data: string, w: number, h: number } | null): jsPDF {
    const W = 80, M = 4, UW = W - M * 2, xPrecio = W - M;

    const dibujar = (doc: jsPDF): number => {
      let y = M;
      const separador = () => {
        doc.setLineDashPattern([1, 1], 0);
        doc.setLineWidth(0.2);
        doc.setDrawColor(100);
        doc.line(M, y, W - M, y);
        doc.setLineDashPattern([], 0);
        y += 4;
      };

      if (logo) {
        let w = 30;
        let h = w * logo.h / logo.w;
        if (h > 18) { h = 18; w = h * logo.w / logo.h; }
        doc.addImage(logo.data, 'PNG', (W - w) / 2, y, w, h);
        y += h + 3;
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text('ELECTRAMETAL NORPERÚ S.A.C.', W / 2, y + 2, { align: 'center' });
      y += 5;
      doc.setFontSize(8);
      doc.text('Comprobante de venta', W / 2, y + 2, { align: 'center' });
      y += 6;
      separador();

      const datos: [string, string][] = [
        ['N° venta', v.codigo],
        ['Fecha', this.fmtFecha(v.fecha)],
        ['Cliente', v.compradorNombre],
        ['Documento', v.compradorDoc]
      ];
      datos.push(['Vendido por', v.vendedor || 'No registrado']);

      doc.setFontSize(8);
      datos.forEach(([k, val]) => {
        doc.setFont('helvetica', 'bold');
        doc.text(`${k}:`, M, y);
        doc.setFont('helvetica', 'normal');
        const lineas: string[] = doc.splitTextToSize(String(val), UW - 20);
        doc.text(lineas, M + 20, y);
        y += Math.max(lineas.length * 3.6, 4);
      });
      y += 1;
      separador();

      v.items.forEach((it, i) => {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        doc.text(`${i + 1}. ${it.serie}`, M, y);
        doc.text(this.fmtPrecio(it.precio), xPrecio, y, { align: 'right' });
        y += 3.6;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7);
        const det: string[] = doc.splitTextToSize(`${it.almacen} · ${it.gas} · Cap: ${it.capValor} ${it.um} · Qty: 1`, UW);
        doc.text(det, M + 3, y);
        y += det.length * 3.2 + 1.5;
      });

      separador();
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text(`TOTAL (${v.items.length})`, M, y);
      doc.text(this.fmtPrecio(v.total), xPrecio, y, { align: 'right' });
      y += 7;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.text('Gracias por su compra', W / 2, y, { align: 'center' });
      y += 4;
      doc.setFont('helvetica', 'bold');
      doc.text('Documento sin valor tributario.', W / 2, y, { align: 'center' });
      return y + M;
    };

    // Primero se mide el alto y luego se genera el PDF con esa altura
    const alto = dibujar(new jsPDF({ unit: 'mm', format: [W, 1000] }));
    const doc = new jsPDF({ unit: 'mm', format: [W, Math.max(alto, 60)] });
    dibujar(doc);
    return doc;
  }

  // ----- A4 -----
  private pdfA4(v: VentaRealizada, logo: { data: string, w: number, h: number } | null): jsPDF {
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const M = 14;
    const ANCHO = 210;
    let y = M;

    const asegurarEspacio = (alto: number) => {
      if (y + alto > 285) { doc.addPage(); y = M; }
    };

    // Encabezado con logo
    const ALTO_LOGO = 16;
    let xTexto = M;
    if (logo) {
      let anchoLogo = ALTO_LOGO * logo.w / logo.h;
      let altoLogo = ALTO_LOGO;
      if (anchoLogo > 50) { anchoLogo = 50; altoLogo = anchoLogo * logo.h / logo.w; }
      doc.addImage(logo.data, 'PNG', M, M, anchoLogo, altoLogo);
      xTexto = M + anchoLogo + 5;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text('ELECTRAMETAL NORPERÚ S.A.C.', xTexto, y + 5);
    y += 11;
    doc.setFontSize(12);
    doc.text('Comprobante de venta', xTexto, y);
    y += 3;
    if (logo) y = Math.max(y, M + ALTO_LOGO + 2);
    doc.setDrawColor(0, 168, 89);
    doc.setLineWidth(0.6);
    doc.line(M, y, ANCHO - M, y);
    y += 7;

    // Datos de la venta
    const fecha = this.fmtFecha(v.fecha);
    const datos: [string, string][] = [
      ['N° de venta', v.codigo],
      ['Fecha', fecha],
      ['Cliente', v.compradorNombre],
      ['Documento', v.compradorDoc],
      ['Vendido por', v.vendedor || 'No registrado']
    ];
    doc.setFontSize(10);
    datos.forEach(([k, val]) => {
      doc.setFont('helvetica', 'bold');
      doc.text(`${k}:`, M, y);
      doc.setFont('helvetica', 'normal');
      const lineas: string[] = doc.splitTextToSize(String(val), ANCHO - M - (M + 38));
      doc.text(lineas, M + 38, y);
      y += Math.max(lineas.length * 5, 6);
    });
    y += 4;

    // Tabla de cilindros: Ítem | Almacén | Nro. Serie | Tipo de Gas | Capacidad | U.M | Qty | Precio
    const xPrecio = ANCHO - M - 2;
    const X = { item: M + 2, alm: M + 12, serie: 64, gas: 94, cap: 130, um: 150, qty: 164 };
    doc.setFillColor(230, 247, 239);
    doc.rect(M, y - 4.5, ANCHO - M * 2, 7, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('Ítem', X.item, y);
    doc.text('Almacén', X.alm, y);
    doc.text('Nro. Serie', X.serie, y);
    doc.text('Tipo de Gas', X.gas, y);
    doc.text('Capacidad', X.cap, y);
    doc.text('U.M', X.um, y);
    doc.text('Qty', X.qty, y);
    doc.text('Precio', xPrecio, y, { align: 'right' });
    y += 6;

    doc.setFont('helvetica', 'normal');
    v.items.forEach((it, i) => {
      doc.setFontSize(8.5);
      const lAlm: string[] = doc.splitTextToSize(it.almacen || '-', 35);
      const lSerie: string[] = doc.splitTextToSize(it.serie, 28);
      const lGas: string[] = doc.splitTextToSize(it.gas, 33);
      const alto = Math.max(lAlm.length, lSerie.length, lGas.length, 1) * 4.2 + 2;
      asegurarEspacio(alto);
      doc.text(String(i + 1), X.item, y);
      doc.text(lAlm, X.alm, y);
      doc.text(lSerie, X.serie, y);
      doc.text(lGas, X.gas, y);
      doc.text(it.capValor, X.cap, y);
      doc.text(it.um || '-', X.um, y);
      doc.text('1', X.qty, y);
      doc.text(this.fmtPrecio(it.precio), xPrecio, y, { align: 'right' });
      y += alto;
    });
    doc.setFontSize(7.5);
    doc.text('U.M = Unidad de medida · Qty = Cantidad', M + 2, y);
    y += 3;

    // Total
    asegurarEspacio(14);
    y += 2;
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.3);
    doc.line(M, y, ANCHO - M, y);
    y += 7;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(`Cilindros vendidos: ${v.items.length}`, M + 2, y);
    doc.text(`TOTAL: ${this.fmtPrecio(v.total)}`, xPrecio, y, { align: 'right' });

    // Los comprobantes son internos
    asegurarEspacio(14);
    y += 14;
    doc.setFontSize(10);
    doc.text('Documento sin valor tributario.', ANCHO / 2, y, { align: 'center' });

    return doc;
  }

  private async mostrarToast(message: string, color: 'success' | 'warning' | 'danger') {
    const toast = await this.toastCtrl.create({ message, duration: 3000, color, position: 'top' });
    await toast.present();
  }
}