import { Component, ChangeDetectorRef, ViewChild, ElementRef } from '@angular/core';
import { CommonModule, NgClass } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NavController } from '@ionic/angular';
import {
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonButton,
  IonIcon,
  IonContent,
  IonSearchbar,
  IonSpinner,
  IonModal,
  IonFooter
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  arrowBackOutline,
  searchOutline,
  downloadOutline,
  printOutline,
  documentTextOutline,
  exitOutline,
  cubeOutline,
  shieldCheckmarkOutline,
  swapVerticalOutline,
  closeCircleOutline,
  flaskOutline,
  chevronForwardOutline,
  alertCircleOutline,
  eyeOutline
} from 'ionicons/icons';
import { jsPDF } from 'jspdf';
import { SupabaseService } from '../services/supabase';
import { ExportadorArchivosService } from '../services/exportador-archivos';
import JsBarcode from 'jsbarcode';

type TipoMov = 'INGRESO' | 'SALIDA' | 'RECOJO';
type IdReporte = 'calle' | 'planta' | 'ph' | 'movimientos';

/** Un movimiento de UN cilindro (los lotes de ingreso/salida se separan en una fila por serie). */
interface Mov {
  tipo: TipoMov;
  serie: string;
  gas: string;
  capacidad: string;
  fecha: Date;
  cliente: string;
  ruc: string;         // RUC / documento del cliente ('' si no se conoce)
  almacen: string;     // ingreso/recojo: dónde llegó · salida: de dónde salió (o a dónde, si es traslado)
  traslado: boolean;
  detalle: string;
  usuario: string;     // quién hizo el movimiento ('' si no quedó registrado)
  estadoIngreso?: string;   // solo ingresos: estado con el que se ingresó (LLENO, VACIO, P.H.…)
  proveedor?: boolean;      // solo salidas: el cilindro se envió a un proveedor (no a un cliente)
}

interface Situacion {
  estado: 'FUERA' | 'DENTRO' | 'SIN';
  mov?: Mov;
}

interface VistaResumen {
  kpis: { n: number | string; t: string; tono?: 'alerta' | 'ok' }[];
  gases: { k: string; n: number }[];
  detalleTitulo?: string;
  detalle?: { k: string; n: number; sub?: string }[];
}

interface TablaReporte {
  id: IdReporte;
  titulo: string;
  subtitulo: string;
  cols: { t: string; w: number }[];   // w en mm (suman 182)
  filas: string[][];
  alertas: boolean[];                 // filas a resaltar en rojo
  resumen: string[];
  vista: VistaResumen;                // resumen compacto para la pantalla
  idxTitulo: number;                  // columna que hace de título en la vista previa
  idxBarras?: number;                 // columna cuyo valor (la serie) se dibuja como código de barras
  rel?: {                             // "Relación de envases" de un cliente (pantalla tipo Linde, adaptada al celular)
    tipo: 'CLIENTE' | 'PROVEEDOR';
    cliente: string;
    ruc: string;
    codigoCliente: string;
    sucursal: string;                 // almacén filtrado ('' = todas)
    total: number;
    pedirCliente: boolean;
    productos: {
      codigo: string;
      descripcion: string;
      filas: { suc: string; sucursal: string; codCliente: string; serie: string; ubicacion: string; estado: string; devuelto: boolean; alerta: boolean }[];
    }[];
  };
}

const SIN_UBICACION = 'Sin movimientos (ubicación no registrada)';

@Component({
  selector: 'app-reportes',
  templateUrl: './reportes.html',
  styleUrls: ['./reportes.scss'],
  standalone: true,
  imports: [
    CommonModule,
    NgClass,
    FormsModule,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonIcon,
    IonContent,
    IonSearchbar,
    IonSpinner,
    IonModal,
    IonFooter
  ]
})
export class ReportesPage {

  cargando = false;
  avisos: string[] = [];

  // ---- Datos en memoria (se leen una vez al entrar: así las búsquedas son instantáneas) ----
  cilindros: any[] = [];
  almacenes: string[] = [];
  proveedores: { id: string; nombre: string; ruc: string; codigo?: string }[] = [];
  private mapAlm = new Map<string, string>();
  private mapCli = new Map<string, string>();
  private mapDoc = new Map<string, string>();
  private recojosProv: any[] = [];
  private cilRecojoProv: any[] = [];
  private listaClientes: { nombre: string; ruc: string; codigo: string }[] = [];
  // Usuario que tiene la sesión abierta (el del Perfil): sale como "Impreso por" en los PDF
  usuarioActual = '';
  private usuarioActualId = '';
  private mapUsu = new Map<string, string>();
  private movs: Mov[] = [];
  private movsPorSerie = new Map<string, Mov[]>();
  private situaciones = new Map<string, Situacion>();

  // ---- Buscador por número de serie ----
  busqueda = '';
  sugerencias: any[] = [];
  sel: any = null;
  selMovs: Mov[] = [];
  selSit: Situacion = { estado: 'SIN' };
  sinResultado = false;

  // ---- Reportes generales ----
  reportes: { id: IdReporte; titulo: string; desc: string; icono: string }[] = [
    { id: 'calle', titulo: 'Cilindros prestados / Asignación', desc: 'Cilindros que cada cliente tiene en su poder, por tipo de gas', icono: 'exit-outline' },
    { id: 'planta', titulo: 'Inventario en planta', desc: 'Cilindros dentro, por almacén, propietario y tipo de gas', icono: 'cube-outline' },
    { id: 'ph', titulo: 'Pruebas hidrostáticas', desc: 'Cilindros con la PH vencida o por vencer', icono: 'shield-checkmark-outline' },
    { id: 'movimientos', titulo: 'Movimientos', desc: 'Ingresos, salidas y recojos por fechas', icono: 'swap-vertical-outline' }
  ];
  reporteActivo: IdReporte | null = null;
  tabla: TablaReporte | null = null;

  // Filtros
  fTexto = '';
  fAlmacen = '';
  fGas = '';
  fProp = '';          // '' = sin filtro · 'ELECTRAMETAL' · 'CLIENTES' · 'PROVEEDORES'
  fMeses = '6';
  fDesde = '';
  fHasta = '';
  fTipo = '';
  fCliente = '';       // reporte de asignación: clave del cliente elegido
  fDevueltos = false;  // reporte de asignación: ver también los cilindros devueltos (rango Desde/Hasta)
  relSel = '';         // fila tocada en la relación de envases (se resalta como en Linde)
  clientesCalle: { clave: string; nombre: string; ruc: string; codigo: string; tipo: 'CLIENTE' | 'PROVEEDOR'; idProv?: string }[] = [];

  // Buscador de cliente / proveedor (por nombre, RUC o DNI)
  buscaCli = '';
  listaCliAbierta = false;

  // El buscador se escribe en el mismo campo; los resultados salen debajo y se ajustan a lo que se ve sobre el teclado
  @ViewChild('cliInputBusqueda') private cliInputBusqueda?: ElementRef<HTMLInputElement>;
  listaAlto = 260;
  private alturaBase = 0;
  private tecladoAlto = 0;

  private vvActualizar = () => { this.calcularAltoLista(); };
  private tecladoMostrar = (e: any) => { this.tecladoAlto = Number(e?.keyboardHeight) || 0; this.calcularAltoLista(); };
  private tecladoOcultar = () => { this.tecladoAlto = 0; this.calcularAltoLista(); };

  /** Espacio extra abajo solo si el celular NO achicó la pantalla al salir el teclado (así no se cuenta dos veces). */
  get espacioTeclado(): number {
    const visible = Math.min(window.visualViewport?.height ?? Infinity, window.innerHeight);
    return visible < this.alturaBase - 80 ? 0 : this.tecladoAlto;
  }

  /** Alto de la lista = lo que queda visible entre el campo y el teclado. */
  private calcularAltoLista() {
    const el = this.cliInputBusqueda?.nativeElement;
    if (!el) return;
    const vv = window.visualViewport;
    const arriba = vv ? vv.offsetTop : 0;
    const alto = vv ? vv.height : window.innerHeight;
    const r = el.getBoundingClientRect();
    this.listaAlto = Math.max(150, Math.floor(arriba + alto - r.bottom - 16 - this.espacioTeclado));
    this.cdRef.detectChanges();
  }

  /** Sube el campo hasta arriba de la pantalla para que los resultados tengan sitio sobre el teclado. */
  private llevarBuscadorArriba() {
    this.cliInputBusqueda?.nativeElement.scrollIntoView({ block: 'start', behavior: 'smooth' });
    setTimeout(() => this.calcularAltoLista(), 350);
  }

  abrirBuscadorCli() {
    if (this.listaCliAbierta) return;
    this.alturaBase = window.innerHeight;
    this.listaCliAbierta = true;
    window.visualViewport?.addEventListener('resize', this.vvActualizar);
    window.addEventListener('resize', this.vvActualizar);
    window.addEventListener('keyboardWillShow', this.tecladoMostrar);
    window.addEventListener('keyboardWillHide', this.tecladoOcultar);
    setTimeout(() => this.llevarBuscadorArriba(), 250);   // cuando ya salió el teclado
    setTimeout(() => this.llevarBuscadorArriba(), 650);
  }

  cerrarBuscadorCli() {
    this.listaCliAbierta = false;
    this.tecladoAlto = 0;
    window.visualViewport?.removeEventListener('resize', this.vvActualizar);
    window.removeEventListener('resize', this.vvActualizar);
    window.removeEventListener('keyboardWillShow', this.tecladoMostrar);
    window.removeEventListener('keyboardWillHide', this.tecladoOcultar);
  }

  private sinTildes(t: any): string {
    return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  }

  get clienteElegido() {
    return this.clientesCalle.find(x => x.clave === this.fCliente) || null;
  }

  /** Resultados del buscador, separados en clientes y proveedores (máx. 40 de cada uno). */
  get resultadosCli() {
    const q = this.sinTildes(this.buscaCli);
    const coincide = (x: { nombre: string; ruc: string; codigo: string }) =>
      !q || this.sinTildes(x.nombre).includes(q) || String(x.ruc || '').includes(q) || this.sinTildes(x.codigo).includes(q);
    const todos = this.clientesCalle.filter(coincide);
    const clientes = todos.filter(x => x.tipo === 'CLIENTE');
    const proveedores = todos.filter(x => x.tipo === 'PROVEEDOR');
    return {
      clientes: clientes.slice(0, 40), totalClientes: clientes.length,
      proveedores: proveedores.slice(0, 40), totalProveedores: proveedores.length,
      vacio: todos.length === 0
    };
  }

  elegirCliente(clave: string) {
    this.fCliente = clave;
    this.buscaCli = '';
    this.cerrarBuscadorCli();
    this.generar();
  }

  get listaSoloClientes() { return this.clientesCalle.filter(x => x.tipo === 'CLIENTE'); }
  get listaSoloProveedores() { return this.clientesCalle.filter(x => x.tipo === 'PROVEEDOR'); }
  readonly gases = ['OXÍGENO', 'ACETILENO', 'ARGÓN', 'NITRÓGENO', 'DIÓXIDO DE CARBONO', 'MEZCLA'];

  constructor(
    private supabaseService: SupabaseService,
    private archivos: ExportadorArchivosService,
    private cdRef: ChangeDetectorRef,
    private navCtrl: NavController
  ) {
    addIcons({
      arrowBackOutline,
      searchOutline,
      downloadOutline,
      printOutline,
      documentTextOutline,
      exitOutline,
      cubeOutline,
      shieldCheckmarkOutline,
      swapVerticalOutline,
      closeCircleOutline,
      flaskOutline,
      chevronForwardOutline,
      alertCircleOutline,
      eyeOutline
    });

    const hoy = new Date();
    const hace30 = new Date();
    hace30.setDate(hoy.getDate() - 30);
    this.fHasta = this.isoLocal(hoy);
    this.fDesde = this.isoLocal(hace30);
  }

  ionViewWillEnter() {
    this.cargarDatos();
  }

  regresar() {
    this.navCtrl.back();
  }

  // =====================================================================
  //  CARGA DE DATOS
  // =====================================================================

  private async leer(nombre: string): Promise<any[]> {
    try {
      const { data, error } = await this.supabaseService.supabase.from(nombre).select('*');
      if (error) {
        this.avisos.push(`No se pudo leer "${nombre}": ${error.message}`);
        return [];
      }
      return data || [];
    } catch {
      this.avisos.push(`No se pudo leer "${nombre}".`);
      return [];
    }
  }

  async cargarDatos() {
    this.cargando = true;
    this.avisos = [];
    this.cdRef.detectChanges();

    try {
      const [rc, ingresos, salidas, recojos, almacenes, clientes, proveedores, recojosProv, cilRecojoProv] = await Promise.all([
        this.supabaseService.supabase
          .from('cilindros')
          .select('*, clientes ( nombre_razon_social, tipo_documento, num_documento )')
          .order('numero_serie', { ascending: true }),
        this.leer('ingreso_cilindros'),
        this.leer('salida_cilindros'),
        this.leer('recojos'),
        this.leer('almacenes'),
        this.leer('clientes'),
        this.leer('proveedores'),
        this.leer('recojos_proveedor'),
        this.leer('recojo_proveedor_cilindros')
      ]);
      this.recojosProv = recojosProv;
      this.cilRecojoProv = cilRecojoProv;

      if (rc.error) {
        this.avisos.push(`No se pudo leer "cilindros": ${rc.error.message}`);
      }
      this.cilindros = rc.data || [];

      this.mapAlm = new Map(almacenes.map(a => [String(a.id), a.nombre || '']));
      this.almacenes = almacenes.map(a => a.nombre).filter(n => !!n);
      this.mapCli = new Map(clientes.map(c => [String(c.id), c.nombre_razon_social || '']));
      this.proveedores = proveedores
        .map(p => ({
          id: String(p.id),
          ruc: String(p.ruc || p.num_documento || ''),
          nombre: String(p.razon_social || p.nombre_razon_social || p.nombre || p.ruc || ''),
          codigo: this.codigoVisible(p.codigo ?? p.codigo_proveedor, String(p.ruc || p.num_documento || ''))
        }))
        .filter(p => !!p.nombre)
        .sort((a, b) => a.nombre.localeCompare(b.nombre));
      this.mapDoc = new Map(clientes.map(c => [String(c.id), String(c.num_documento || '')]));
      this.listaClientes = clientes.map(c => ({
        nombre: String(c.nombre_razon_social || '').toUpperCase().trim(),
        ruc: String(c.num_documento || '').trim(),
        codigo: this.codigoVisible(c.codigo ?? c.codigo_cliente, String(c.num_documento || ''))
      }));

      await this.cargarUsuarios();
      this.armarMovimientos(ingresos, salidas, recojos);

      // Si ya había un cilindro abierto o un reporte elegido, se refrescan
      if (this.sel) this.seleccionar(this.cilindros.find(c => c.id === this.sel.id) || this.sel);
      if (this.reporteActivo) this.generar();
    } catch (err) {
      console.error('[Reportes] Error inesperado:', err);
      this.avisos.push('Ocurrió un error al cargar los datos.');
    } finally {
      this.cargando = false;
      this.cdRef.detectChanges();
    }
  }

  /**
   * Usuario de la sesión (nombre del Perfil) y nombres de los demás usuarios,
   * para mostrar quién hizo cada movimiento.
   */
  private async cargarUsuarios() {
    let nombre = '';
    let email = '';
    let id = '';
    try {
      const { data } = await this.supabaseService.supabase.auth.getUser();
      const u: any = data?.user;
      if (u) {
        id = u.id || '';
        email = u.email || '';
        const m: any = u.user_metadata || {};
        nombre = m['nombre'] || m['nombres'] || m['name'] || m['full_name'] || m['display_name'] || '';
      }
    } catch { /* se sigue con lo que haya guardado en el Perfil */ }

    if (!nombre) {
      try { nombre = localStorage.getItem('nombreUsuario') || ''; } catch { /* sin almacenamiento */ }
    }

    this.usuarioActualId = id;
    this.usuarioActual = nombre || email || 'Usuario no identificado';

    this.mapUsu = new Map();
    if (id) this.mapUsu.set(id, this.usuarioActual);

    // Nombres de otros usuarios, si existe una tabla de perfiles legible
    for (const tabla of ['perfiles', 'usuarios', 'profiles']) {
      try {
        const { data, error } = await this.supabaseService.supabase.from(tabla).select('*');
        if (error || !data) continue;
        data.forEach((r: any) => {
          const n = r.nombre_completo || r.nombre || r.nombres || r.full_name || r.name || r.email || r.correo;
          if (r.id != null && n && !this.mapUsu.has(String(r.id))) this.mapUsu.set(String(r.id), String(n));
        });
      } catch { /* la tabla puede no existir */ }
    }
  }

  /** Quién hizo un registro: el nombre guardado con él, o el que corresponde a su usuario_id. */
  private usuarioDe(r: any, it?: any): string {
    const guardado = it?.registrado_por || r?.registrado_por || r?.usuario_nombre
      || (typeof r?.usuario === 'string' ? r.usuario : '');
    if (guardado) return String(guardado);
    return r?.usuario_id != null ? this.mapUsu.get(String(r.usuario_id)) || '' : '';
  }

  private clave(serie: any): string {
    return String(serie ?? '').replace(/\s+/g, '').toLowerCase();
  }

  private lote(v: any): any[] {
    if (!v) return [];
    if (typeof v === 'string') {
      try { v = JSON.parse(v); } catch { return []; }
    }
    return Array.isArray(v) ? v : [];
  }

  private fecha(v: any): Date | null {
    if (!v) return null;
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }

  /** Convierte los lotes de ingreso, salida y recojo en movimientos por cilindro. */
  private armarMovimientos(ingresos: any[], salidas: any[], recojos: any[]) {
    const nomAlm = (id: any) => (id != null ? this.mapAlm.get(String(id)) || '' : '');
    const nomCli = (id: any) => (id != null ? this.mapCli.get(String(id)) || '' : '');
    const docCli = (id: any) => (id != null ? this.mapDoc.get(String(id)) || '' : '');
    const movs: Mov[] = [];

    ingresos.forEach(r => {
      const f = this.fecha(r.created_at);
      if (!f) return;
      this.lote(r.cilindros_ingresados).forEach((it: any) => {
        movs.push({
          tipo: 'INGRESO',
          serie: String(it?.numero_serie ?? '').trim(),
          gas: it?.tipo_gas || '',
          capacidad: it?.capacidad || '',
          fecha: f,
          cliente: nomCli(r.cliente_id),
          ruc: docCli(r.cliente_id),
          almacen: nomAlm(r.almacen_id),
          traslado: false,
          detalle: r.observacion || '',
          usuario: this.usuarioDe(r, it),
          estadoIngreso: String(r.estado ?? '').trim()
        });
      });
    });

    salidas.forEach(r => {
      const f = this.fecha(r.created_at);
      if (!f) return;
      const cliente = nomCli(r.cliente_id);
      const destino = nomAlm(r.almacen_destino_id);
      const traslado = !cliente && !!destino;
      this.lote(r.cilindros_egresados).forEach((it: any) => {
        // Envío a proveedor: el cilindro lo tiene el proveedor, no un cliente (no es asignación)
        const dePro = it?.destino_tipo === 'PROVEEDOR';
        movs.push({
          tipo: 'SALIDA',
          serie: String(it?.numero_serie ?? '').trim(),
          gas: it?.tipo_gas || '',
          capacidad: it?.capacidad || '',
          fecha: f,
          cliente: dePro ? String(it?.destino_nombre || it?.destino || 'Proveedor') : cliente,
          ruc: dePro ? String(it?.destino_documento || '') : docCli(r.cliente_id),
          almacen: !dePro && traslado ? destino : nomAlm(r.almacen_id),
          traslado: !dePro && traslado,
          proveedor: dePro,
          detalle: r.observacion || '',
          usuario: this.usuarioDe(r, it)
        });
      });
    });

    recojos.forEach(r => {
      const f = this.fecha(r.fecha_recojo) || this.fecha(r.created_at);
      if (!f) return;
      movs.push({
        tipo: 'RECOJO',
        serie: String(r.codigo_qr ?? '').trim(),
        gas: '',
        capacidad: '',
        fecha: f,
        cliente: r.cliente_id != null ? nomCli(r.cliente_id) : String(r.cliente ?? ''),
        ruc: docCli(r.cliente_id),
        almacen: nomAlm(r.almacen_destino_id),
        traslado: false,
        detalle: [r.motivo, r.estado].filter((t: any) => !!t).join(' · '),
        usuario: this.usuarioDe(r)
      });
    });

    // La tabla de recojos no guarda usuario: se toma del reingreso que el recojo
    // deja en Ingresos (misma serie, a los pocos minutos).
    movs.filter(m => m.tipo === 'RECOJO' && !m.usuario).forEach(rec => {
      const k = this.clave(rec.serie);
      const par = movs.find(i => i.tipo === 'INGRESO' && !!i.usuario && this.clave(i.serie) === k
        && Math.abs(i.fecha.getTime() - rec.fecha.getTime()) < 5 * 60000);
      if (par) rec.usuario = par.usuario;
    });

    this.movs = movs.filter(m => !!m.serie).sort((a, b) => a.fecha.getTime() - b.fecha.getTime());

    // Índices por serie y situación actual (el último movimiento manda)
    this.movsPorSerie = new Map();
    this.situaciones = new Map();
    this.movs.forEach(m => {
      const k = this.clave(m.serie);
      const lista = this.movsPorSerie.get(k) || [];
      lista.push(m);
      this.movsPorSerie.set(k, lista);
      this.situaciones.set(k, { estado: (m.tipo === 'SALIDA' && !m.traslado) ? 'FUERA' : 'DENTRO', mov: m });
    });
  }

  private situacion(serie: any): Situacion {
    return this.situaciones.get(this.clave(serie)) || { estado: 'SIN' };
  }

  // =====================================================================
  //  BUSCADOR POR NÚMERO DE SERIE
  // =====================================================================

  buscarSerie(event?: any) {
    if (event) this.busqueda = (event?.detail?.value ?? '').toString();
    const t = this.busqueda.trim().toLowerCase();
    this.sinResultado = false;

    if (!t) {
      this.sugerencias = [];
      this.sel = null;
      return;
    }

    this.sugerencias = this.cilindros
      .filter(c => String(c.numero_serie || '').toLowerCase().includes(t))
      .slice(0, 8);

    // Si lo escrito coincide exacto con una serie, se abre de una vez
    const exacto = this.cilindros.find(c => this.clave(c.numero_serie) === this.clave(t));
    if (exacto) {
      this.seleccionar(exacto);
      this.sugerencias = [];
    } else {
      this.sel = null;
      this.sinResultado = this.sugerencias.length === 0;
    }
    this.cdRef.detectChanges();
  }

  /** Enter: abre el primer resultado de la lista. */
  elegirPrimero() {
    if (this.sugerencias.length > 0) {
      this.seleccionar(this.sugerencias[0]);
      this.sugerencias = [];
    }
  }

  seleccionar(c: any) {
    this.sel = c;
    this.busqueda = c.numero_serie;
    this.sugerencias = [];
    this.sinResultado = false;
    const k = this.clave(c.numero_serie);
    this.selMovs = [...(this.movsPorSerie.get(k) || [])].sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
    this.selSit = this.situacion(c.numero_serie);
    this.cdRef.detectChanges();
  }

  limpiarBusqueda() {
    this.busqueda = '';
    this.sugerencias = [];
    this.sel = null;
    this.sinResultado = false;
  }

  textoSituacion(): string {
    const s = this.selSit;
    if (s.estado === 'SIN' || !s.mov) return 'Sin movimientos registrados';
    if (s.estado === 'FUERA') {
      return `Fuera de planta · lo tiene ${(s.mov.cliente || 'un cliente sin nombre').toUpperCase()}`;
    }
    return `Dentro de planta · ${s.mov.almacen || 'almacén sin especificar'}`;
  }

  detalleSituacion(): string {
    const s = this.selSit;
    if (!s.mov) return '';
    if (s.estado === 'FUERA') {
      const dias = Math.floor((Date.now() - s.mov.fecha.getTime()) / 86400000);
      return `Salió el ${this.fmtCorta(s.mov.fecha)} (hace ${dias} día${dias === 1 ? '' : 's'})`;
    }
    return `Desde el ${this.fmtCorta(s.mov.fecha)}`;
  }

  tituloMov(m: Mov): string {
    if (m.tipo === 'INGRESO') return 'Ingresó a ELECTRAMETAL';
    if (m.tipo === 'RECOJO') return 'Se recogió';
    return m.traslado ? 'Traslado entre almacenes' : 'Salió de ELECTRAMETAL';
  }

  descripcionMov(m: Mov): string {
    const base = this.descripcionBase(m);
    return m.detalle ? `${base} · Motivo: ${m.detalle}` : base;
  }

  private descripcionBase(m: Mov): string {
    const cli = m.cliente ? m.cliente.toUpperCase() : '';
    const alm = m.almacen ? m.almacen.toUpperCase() : '';
    if (m.tipo === 'INGRESO') {
      return [alm && `Almacén: ${alm}`, cli && `Entregó: ${cli}`].filter(t => !!t).join(' · ') || 'Almacén sin especificar';
    }
    if (m.tipo === 'RECOJO') {
      return [cli && `Recogido de: ${cli}`, alm && `Llegó a: ${alm}`].filter(t => !!t).join(' · ') || 'Sin detalle';
    }
    if (m.traslado) return alm ? `Trasladado a: ${alm}` : 'Sin detalle';
    return [cli && `Cliente: ${cli}`, alm && `Del almacén: ${alm}`].filter(t => !!t).join(' · ') || 'Sin detalle';
  }

  obtenerClaseGas(tipoGas: string): string {
    if (!tipoGas) return '';
    const gas = tipoGas.toUpperCase();
    if (gas.includes('OXÍGENO') || gas.includes('OXIGENO')) return 'gas-oxigeno';
    if (gas.includes('ACETILENO')) return 'gas-acetileno';
    if (gas.includes('MEZCLA') || gas.includes('ESTARGOR') || gas.includes('ARGÓN') || gas.includes('ARGON')) return 'gas-estargor';
    if (gas.includes('NITRÓGENO') || gas.includes('NITROGENO')) return 'gas-nitrogeno';
    if (gas.includes('DIÓXIDO') || gas.includes('DIOXIDO') || gas.includes('CO2')) return 'gas-co2';
    return '';
  }

  capacidadDe(c: any): string {
    const partes: string[] = [];
    if (c?.litros) partes.push(`${c.litros} L`);
    if (c?.contenido) {
      const unidad = String(c.tipo_gas || '').toUpperCase() === 'ACETILENO' ? 'kg' : (c.unidad_medida || '');
      partes.push(`${c.contenido} ${unidad}`.trim());
    }
    return partes.join(' · ') || '-';
  }

  // =====================================================================
  //  REPORTES GENERALES
  // =====================================================================

  elegirReporte(id: IdReporte) {
    this.reporteActivo = this.reporteActivo === id ? null : id;
    this.fTexto = '';
    this.fAlmacen = '';
    this.fGas = '';
    this.fProp = '';
    this.fTipo = '';
    this.fCliente = '';
    this.buscaCli = '';
    this.cerrarBuscadorCli();
    this.fDevueltos = false;
    this.generar();

    // Al abrir un reporte, la pantalla sube hasta su panel para que el buscador quede a la vista
    if (this.reporteActivo) {
      setTimeout(() => document.getElementById('panel-reporte')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
    }
  }

  private normTxt(t: any): string {
    return String(t || '').toUpperCase().replace(/\s+/g, ' ').trim();
  }

  /** Lista del buscador: CLIENTES por un lado y PROVEEDORES por otro, sin repetidos. Sirve a los 4 reportes. */
  private armarClientes() {
    const norm = (t: any) => this.normTxt(t);
    const esAlmacenOProv = (n: string) => !n || n.startsWith('CLIENTE SIN NOMBRE') || /^(ALMAC[EÉ]N|PROVEEDOR)\b/.test(n);
    const provDe = (nombre: string, ruc: string) => this.proveedores.find(p =>
      (!!ruc && !!p.ruc && p.ruc === ruc) || norm(p.nombre) === norm(nombre));

    const mapa = new Map<string, { clave: string; nombre: string; ruc: string; codigo: string; tipo: 'CLIENTE' | 'PROVEEDOR'; idProv?: string }>();

    // Proveedores: los de la tabla `proveedores`
    this.proveedores.forEach(p => {
      const n = norm(p.nombre);
      if (n) mapa.set('P:' + p.id, { clave: 'P:' + p.id, nombre: n, ruc: p.ruc || '', codigo: p.codigo || this.codigoVisible('', p.ruc), tipo: 'PROVEEDOR', idProv: p.id });
    });

    // Clientes: los de la tabla `clientes` que no son proveedores (un proveedor copiado como cliente se queda solo en proveedores)
    const agregar = (nombre: string, ruc: string, codigo = '') => {
      const n = norm(nombre);
      if (esAlmacenOProv(n) || provDe(n, ruc)) return;
      const k = 'N:' + n;
      const previo = mapa.get(k);
      if (!previo) mapa.set(k, { clave: k, nombre: n, ruc: ruc || '', codigo, tipo: 'CLIENTE' });
      else {
        if (!previo.ruc && ruc) previo.ruc = ruc;   // se queda con el RUC si alguna de las versiones lo trae
        if (!previo.codigo && codigo) previo.codigo = codigo;
      }
    };
    this.listaClientes.forEach(x => agregar(x.nombre, x.ruc, x.codigo));
    this.movs.filter(m => m.tipo !== 'INGRESO').forEach(m => agregar(m.cliente, m.ruc));
    this.clientesCalle = Array.from(mapa.values()).sort((x, y) => x.nombre.localeCompare(y.nombre));
  }

  /** ¿Pertenece al cliente/proveedor elegido en el buscador? Sin elección, todo coincide. */
  private coincideElegido(nombre: any, ruc: any, provId?: any): boolean {
    const sel = this.clienteElegido;
    if (!sel) return true;
    if (sel.tipo === 'PROVEEDOR' && provId != null && provId !== '' && String(provId) === String(sel.idProv)) return true;
    return (!!sel.ruc && String(ruc || '') === sel.ruc) || this.normTxt(nombre) === sel.nombre;
  }

  /** Texto para el subtítulo del reporte cuando hay alguien elegido. */
  private sufijoElegido(): string {
    const sel = this.clienteElegido;
    return sel ? ` · ${sel.tipo === 'PROVEEDOR' ? 'Proveedor' : 'Cliente'}: ${sel.nombre}` : '';
  }

  generar() {
    this.armarClientes();
    switch (this.reporteActivo) {
      case 'calle': this.tabla = this.repCalle(); break;
      case 'planta': this.tabla = this.repPlanta(); break;
      case 'ph': this.tabla = this.repPh(); break;
      case 'movimientos': this.tabla = this.repMovimientos(); break;
      default: this.tabla = null;
    }
    this.cdRef.detectChanges();
  }

  private coincide(texto: string, ...campos: any[]): boolean {
    const t = texto.trim().toLowerCase();
    if (!t) return true;
    return campos.some(c => String(c ?? '').toLowerCase().includes(t));
  }

  /** Cuenta por valor: "OXÍGENO: 3 · ACETILENO: 2". */
  private desglose(valores: string[]): string {
    const m = new Map<string, number>();
    valores.forEach(v => m.set(v, (m.get(v) || 0) + 1));
    return Array.from(m.entries())
      .sort((x, y) => x[0].localeCompare(y[0]))
      .map(([k, n]) => `${k}: ${n}`)
      .join(' · ') || '-';
  }

  /** Cuenta por valor, ordenado de mayor a menor. */
  private conteo(valores: string[]): { k: string; n: number }[] {
    const m = new Map<string, number>();
    valores.forEach(v => m.set(v, (m.get(v) || 0) + 1));
    return Array.from(m.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([k, n]) => ({ k, n }));
  }

  /** Un cilindro es de ELECTRAMETAL si no tiene cliente propietario (o el propietario es ELECTRAMETAL). */
  private esPropio(c: any): boolean {
    if (this.proveedorDe(c)) return false;
    const n = String(c?.clientes?.nombre_razon_social || '').toUpperCase();
    return !n || n.includes('ELECTRAMETAL');
  }

  /** Proveedor dueño del cilindro (por `proveedor_id` o por RUC/nombre en `procedencia`; ajustar si en tu tabla es otro campo). */
  private proveedorDe(c: any) {
    const norm = (s: any) => String(s || '').toUpperCase().replace(/\s+/g, ' ').trim();
    const proc = norm(c?.procedencia);
    return this.proveedores.find(p => {
      const nom = norm(p.nombre);
      return (c?.proveedor_id != null && String(c.proveedor_id) === p.id)
        || (!!p.ruc && proc.includes(p.ruc))
        || (!!p.ruc && String(c?.clientes?.num_documento || '') === p.ruc)   // proveedor copiado como cliente: el RUC no cambia al renombrar
        || (proc.length >= 4 && !!nom && (proc === nom || proc.includes(nom) || nom.includes(proc)));
    });
  }

  private propietarioDe(c: any): string {
    const prov = this.proveedorDe(c);
    if (prov) return prov.nombre.toUpperCase();
    return this.esPropio(c) ? 'ELECTRAMETAL' : String(c.clientes.nombre_razon_social).toUpperCase();
  }

  private nombreProp(): string {
    return this.fProp === 'CLIENTES' ? 'Clientes' : this.fProp === 'PROVEEDORES' ? 'Proveedores' : 'ELECTRAMETAL';
  }

  /** Código de producto del cilindro (ajustar el nombre de la columna si en tu tabla es otro). */
  private codigoDe(c: any): string {
    return String(c?.codigo_producto ?? c?.codigo ?? '-');
  }

  /** Texto legible del estado guardado en el ingreso (mismos nombres que la búsqueda rápida del inicio). */
  private estadoDeIngreso(valor: string): string {
    const v = String(valor || '').trim().toUpperCase();
    const nombres: { [k: string]: string } = {
      'LLENO': 'LLENO',
      'VACIO': 'VACÍO',
      'P.H.': 'PRUEBA HIDROSTÁTICA (P.H.)',
      'CAMBIO_VALVULA': 'CAMBIO DE VÁLVULA',
      'DEVOLUCION': 'DEVOLUCIÓN'
    };
    return nombres[v] || v.replace(/_/g, ' ');
  }

  /** Estado del cilindro: vacío, lleno u otro (ajustar el nombre de la columna si en tu tabla es otro). */
  private estadoDe(c: any): string {
    // Igual que la búsqueda rápida del inicio: manda el estado del último ingreso de esa serie
    const movsSerie = this.movsPorSerie.get(this.clave(c?.numero_serie)) || [];
    for (let i = movsSerie.length - 1; i >= 0; i--) {
      const m = movsSerie[i];
      if (m.tipo === 'INGRESO' && m.estadoIngreso) return this.estadoDeIngreso(m.estadoIngreso);
    }

    const estado = String(c?.estado_cilindro ?? c?.estado ?? '-').toUpperCase();
    return c?.condicion_cilindro ? `${estado} · ${String(c.condicion_cilindro).toUpperCase()}` : estado;
  }

  /** Código que se ve en pantalla: el código propio si existe; si no, el RUC/DNI. Nunca el ID interno (UUID). */
  private codigoVisible(codigo: any, ruc: string): string {
    const c = String(codigo ?? '').trim();
    const esUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(c);
    if (c && !esUuid && c.length <= 14) return c;
    return ruc || '-';
  }

  /** Descripción del producto como en Linde: tipo de gas + capacidad (ej. "ACETILENO 6 m³"). */
  private descripcionProducto(c: any, gas: string): string {
    const cap = c ? String(this.capacidadDe(c) || '') : '';
    return cap && cap !== 'N/A' && cap !== '-' ? `${gas} ${cap}` : gas;
  }

  /**
   * 1) Cilindros prestados / en asignación: los que cada cliente tiene en su poder.
   * Al elegir un cliente se muestra su "Relación de envases" (serie, gas y ubicación actual)
   * y, con "Ver también devueltos", los que devolvió dentro del rango de fechas.
   */
  private repCalle(): TablaReporte {
    const ahora = Date.now();
    const porSerie = new Map<string, any>(this.cilindros.map(c => [this.clave(c.numero_serie), c] as [string, any]));

    // Todos los cilindros que están fuera: en poder de un cliente o de un proveedor
    const baseTodos = this.cilindros
      .map(c => ({ c, s: this.situacion(c.numero_serie) }))
      .filter(x => x.s.estado === 'FUERA' && !!x.s.mov)
      .map(x => {
        const m = x.s.mov as Mov;
        return {
          serie: String(x.c.numero_serie),
          gas: String(x.c.tipo_gas || m.gas || '-').toUpperCase(),
          cliente: (m.cliente || 'Cliente sin nombre registrado').toUpperCase(),
          ruc: m.ruc || '',
          almacen: m.almacen || '',
          prov: !!m.proveedor,
          codProd: this.codigoDe(x.c),
          descProd: this.descripcionProducto(x.c, String(x.c.tipo_gas || m.gas || '-').toUpperCase()),
          usuario: m.usuario || '-',
          fecha: m.fecha,
          dias: Math.floor((ahora - m.fecha.getTime()) / 86400000)
        };
      });
    const base = baseTodos.filter(i => !i.prov);   // asignación: solo clientes (lo que está en un proveedor no es asignación)

    const norm = (t: any) => this.normTxt(t);

    const sel = this.clientesCalle.find(x => x.clave === this.fCliente) || null;
    const esProv = sel?.tipo === 'PROVEEDOR';
    const delCliente = (nombre: string, ruc: string) =>
      !sel || (!!sel.ruc && ruc === sel.ruc) || norm(nombre) === sel.nombre;
    const quien = esProv ? 'proveedor' : 'cliente';
    // Lo que está en poder del elegido: de un proveedor (envíos) o de un cliente (asignaciones)
    const fuente = esProv ? baseTodos.filter(i => i.prov) : base;
    const gasElegido = this.fGas ? this.fGas.toUpperCase() : '';

    const items = fuente
      .filter(i => delCliente(i.cliente, i.ruc))
      .filter(i => !gasElegido || i.gas === gasElegido)
      .filter(i => !this.fAlmacen || i.almacen === this.fAlmacen)
      .filter(i => this.coincide(this.fTexto, i.serie, i.cliente, i.ruc, i.gas))
      .sort((a, b) => a.cliente.localeCompare(b.cliente) || b.dias - a.dias);

    // Devueltos por el cliente elegido dentro del rango de fechas (recojos)
    let devueltos: { serie: string; gas: string; almacen: string; fecha: Date; detalle: string; codProd: string; descProd: string }[] = [];
    if (sel && this.fDevueltos) {
      const desde = this.fDesde ? new Date(`${this.fDesde}T00:00:00`) : null;
      const hasta = this.fHasta ? new Date(`${this.fHasta}T23:59:59`) : null;
      const enPoder = new Set(fuente.filter(i => delCliente(i.cliente, i.ruc)).map(i => this.clave(i.serie)));
      const vistos = new Set<string>();
      // Cliente: recojos a clientes · Proveedor: recojos de proveedor ya COMPLETADOS
      const recojosDe = esProv
        ? this.recojosProv
            .filter(r => String(r.estado || '').toUpperCase() === 'COMPLETADO' && String(r.proveedor_id) === String(sel?.idProv))
            .flatMap(r => {
              const f = this.fecha(r.fecha_ingreso) || this.fecha(r.created_at);
              const alm = r.almacen_destino_id != null ? this.mapAlm.get(String(r.almacen_destino_id)) || '' : '';
              return this.cilRecojoProv
                .filter(d => String(d.recojo_id) === String(r.id))
                .map(d => ({ serie: String(d.numero_serie || ''), fecha: f as Date, almacen: alm, detalle: '' }));
            })
            .filter(m => !!m.serie && !!m.fecha)
        : this.movs
            .filter(m => m.tipo === 'RECOJO' && delCliente(m.cliente, m.ruc))
            .map(m => ({ serie: m.serie, fecha: m.fecha, almacen: m.almacen || '', detalle: m.detalle || '' }));

      devueltos = recojosDe
        .filter(m => (!desde || m.fecha >= desde) && (!hasta || m.fecha <= hasta))
        .sort((a, b) => b.fecha.getTime() - a.fecha.getTime())
        .filter(m => {
          const k = this.clave(m.serie);
          if (enPoder.has(k) || vistos.has(k)) return false;   // si hoy sigue fuera, ya está en la lista de arriba
          vistos.add(k);
          return true;
        })
        .map(m => {
          const cil = porSerie.get(this.clave(m.serie));
          return {
            serie: String(cil?.numero_serie || m.serie),
            gas: String(cil?.tipo_gas || '-').toUpperCase(),
            almacen: m.almacen || '',
            fecha: m.fecha,
            detalle: m.detalle || '',
            codProd: cil ? this.codigoDe(cil) : '-',
            descProd: this.descripcionProducto(cil, String(cil?.tipo_gas || '-').toUpperCase())
          };
        })
        .filter(d => !gasElegido || d.gas === gasElegido)
        .filter(d => !this.fAlmacen || d.almacen === this.fAlmacen)
        .filter(d => this.coincide(this.fTexto, d.serie, d.gas));
    }

    const porCliente = new Map<string, string[]>();
    items.forEach(i => porCliente.set(i.cliente, [...(porCliente.get(i.cliente) || []), i.gas]));
    const largos = items.filter(i => i.dias > 30).length;

    // ---- Con cliente elegido: Relación de envases (como la pantalla de Linde) ----
    if (sel) {
      const rango = `${this.fDesde ? this.fmtIso(this.fDesde) : '…'} al ${this.fHasta ? this.fmtIso(this.fHasta) : '…'}`;
      const codAlm = (nombre: string) => {
        for (const [id, n] of this.mapAlm.entries()) if (n === nombre) return id;
        return '-';
      };
      const codCliente = sel.codigo || '-';

      type FilaRel = { suc: string; sucursal: string; codCliente: string; serie: string; ubicacion: string; estado: string; devuelto: boolean; alerta: boolean };
      const grupos = new Map<string, { codigo: string; descripcion: string; filas: FilaRel[] }>();
      const meter = (codigo: string, descripcion: string, fila: FilaRel) => {
        const k = `${codigo}|${descripcion}`;
        if (!grupos.has(k)) grupos.set(k, { codigo, descripcion, filas: [] });
        (grupos.get(k) as { filas: FilaRel[] }).filas.push(fila);
      };

      items.forEach(i => meter(i.codProd, i.descProd, {
        suc: codAlm(i.almacen), sucursal: i.almacen || '-', codCliente, serie: i.serie,
        ubicacion: `En poder del ${quien}`,
        estado: `Salió ${this.fmtCorta(i.fecha)} · ${i.dias} día(s)`,
        devuelto: false, alerta: i.dias > 30
      }));
      devueltos.forEach(d => meter(d.codProd, d.descProd, {
        suc: codAlm(d.almacen), sucursal: d.almacen || '-', codCliente, serie: d.serie,
        ubicacion: d.almacen ? `En almacén ${d.almacen}` : 'Devuelto',
        estado: `Devuelto ${this.fmtCorta(d.fecha)}`,
        devuelto: true, alerta: false
      }));

      const productos = Array.from(grupos.values()).sort((x, y) => x.descripcion.localeCompare(y.descripcion));
      const plano = productos.flatMap(g => g.filas.map(f => ({ g, f })));

      return {
        id: 'calle',
        titulo: `Relación de envases por ${quien}`,
        subtitulo: `${esProv ? 'Proveedor' : 'Cliente'}: ${sel.nombre}${sel.ruc ? ' · RUC ' + sel.ruc : ''}${this.fAlmacen ? ' · Sucursal: ' + this.fAlmacen : ''}`,
        cols: [{ t: 'Producto', w: 40 }, { t: 'Suc', w: 12 }, { t: 'Sucursal', w: 26 }, { t: esProv ? 'Cód. prov.' : 'Cód. cliente', w: 18 }, { t: 'Nro. serial', w: 28 }, { t: 'Ubicación actual', w: 34 }, { t: 'Estado', w: 24 }],
        filas: plano.map(({ g, f }) => [`${g.codigo} ${g.descripcion}`, f.suc, f.sucursal, f.codCliente, f.serie, f.ubicacion, f.estado]),
        alertas: plano.map(({ f }) => f.alerta),
        resumen: [
          `${esProv ? 'Proveedor' : 'Cliente'}: ${sel.nombre}${sel.ruc ? ' (RUC ' + sel.ruc + ')' : ''} · Código ${codCliente}`,
          `En poder del ${quien}: ${items.length} cilindro(s)`,
          `Por tipo de gas: ${this.desglose(items.map(i => i.gas))}`,
          ...(this.fDevueltos ? [`Devueltos del ${rango}: ${devueltos.length} cilindro(s)`] : []),
          `Con más de 30 días fuera: ${largos}`
        ],
        vista: {
          kpis: [
            { n: items.length, t: `En poder del ${quien}` },
            ...(this.fDevueltos ? [{ n: devueltos.length, t: 'Devueltos' }] : []),
            { n: largos, t: 'Más de 30 días', tono: (largos > 0 ? 'alerta' : 'ok') as 'alerta' | 'ok' }
          ],
          gases: this.conteo(items.map(i => i.gas))
        },
        idxTitulo: 4,
        rel: {
          tipo: sel.tipo,
          cliente: sel.nombre,
          ruc: sel.ruc,
          codigoCliente: codCliente,
          sucursal: this.fAlmacen,
          total: plano.length,
          pedirCliente: false,
          productos
        }
      };
    }

    this.fDevueltos = false;   // "Ver también devueltos" solo existe con un cliente elegido

    // ---- Sin cliente elegido: resumen por cliente (como antes) ----
    return {
      id: 'calle',
      titulo: 'Cilindros prestados / Asignación por cliente',
      subtitulo: this.fTexto ? `Filtro: "${this.fTexto}"` : 'Cilindros que salieron y todavía no se recogen',
      cols: [{ t: 'Serie', w: 24 }, { t: 'Tipo de gas', w: 26 }, { t: 'Cliente', w: 44 }, { t: 'RUC', w: 22 }, { t: 'Salió el', w: 22 }, { t: 'Días', w: 12 }, { t: 'Salida hecha por', w: 32 }],
      filas: items.map(i => [i.serie, i.gas, i.cliente, i.ruc || '-', this.fmtCorta(i.fecha), `${i.dias}`, i.usuario]),
      alertas: items.map(i => i.dias > 30),
      resumen: [
        `Total en poder de clientes: ${items.length} cilindro(s) con ${porCliente.size} cliente(s)`,
        `Por tipo de gas: ${this.desglose(items.map(i => i.gas))}`,
        ...Array.from(porCliente.entries()).map(([cli, gases]) => `${cli}: ${gases.length} (${this.desglose(gases)})`),
        `Con más de 30 días fuera: ${largos}`
      ],
      vista: {
        kpis: [
          { n: items.length, t: 'Cilindros fuera' },
          { n: porCliente.size, t: 'Clientes' },
          { n: largos, t: 'Más de 30 días', tono: largos > 0 ? 'alerta' : 'ok' }
        ],
        gases: this.conteo(items.map(i => i.gas)),
        detalleTitulo: 'Ver por cliente',
        detalle: Array.from(porCliente.entries())
          .map(([cli, gases]) => ({ k: cli, n: gases.length, sub: this.desglose(gases) }))
      },
      idxTitulo: 0
    };
  }

  /** 2) Cilindros dentro de planta, por almacén, propietario y tipo de gas. */
  private repPlanta(): TablaReporte {
    // Al escribir una serie, RUC/DNI, cliente o gas se busca en todos los cilindros (dentro o fuera de planta) y se ignora el filtro de propietario
    const buscando = !!this.clienteElegido;   // con alguien elegido se busca en todos sus cilindros, dentro o fuera de planta
    const items = this.cilindros
      .map(c => ({ c, s: this.situacion(c.numero_serie) }))
      .filter(x => buscando || x.s.estado !== 'FUERA')
      .map(x => ({
        serie: x.c.numero_serie,
        codigo: this.codigoDe(x.c),
        gas: String(x.c.tipo_gas || '-').toUpperCase(),
        capacidad: this.capacidadDe(x.c),
        estado: this.estadoDe(x.c),
        almacen: x.s.estado === 'FUERA'
          ? `Fuera de planta · ${(x.s.mov?.cliente || 'cliente sin nombre').toUpperCase()}`
          : x.s.estado === 'DENTRO' ? (x.s.mov?.almacen || 'Almacén sin especificar') : SIN_UBICACION,
        propietario: this.propietarioDe(x.c),
        propio: this.esPropio(x.c),
        provId: this.proveedorDe(x.c)?.id || '',
        ruc: String(this.proveedorDe(x.c)?.ruc || x.c.clientes?.num_documento || '')
      }))
      .filter(x => !this.fAlmacen || x.almacen === this.fAlmacen)
      .filter(x => !this.fGas || x.gas === this.fGas)
      .filter(x => {
        if (!this.fProp || buscando) return true;
        if (this.fProp === 'ELECTRAMETAL') return x.propio;
        if (this.fProp === 'CLIENTES') return !x.propio && !x.provId;
        return !!x.provId;   // PROVEEDORES
      })
      .filter(x => this.coincideElegido(x.propietario, x.ruc, x.provId))
      .sort((a, b) => a.almacen.localeCompare(b.almacen) || String(a.serie).localeCompare(String(b.serie)));

    const porAlmacen = new Map<string, number>();
    items.forEach(i => porAlmacen.set(i.almacen, (porAlmacen.get(i.almacen) || 0) + 1));
    const propios = items.filter(i => i.propio).length;
    const deProv = items.filter(i => !!i.provId).length;

    const filtros = [this.fAlmacen && `Almacén: ${this.fAlmacen}`, this.fGas && `Gas: ${this.fGas}`,
      !buscando && this.fProp && `Propietario: ${this.nombreProp()}`, this.clienteElegido && this.sufijoElegido().replace(' · ', '')]
      .filter(t => !!t).join(' · ');

    return {
      id: 'planta',
      titulo: 'Inventario de cilindros en planta',
      subtitulo: filtros || 'Todos los cilindros que están dentro de planta',
      cols: [{ t: 'Serie', w: 22 }, { t: 'Código de barras', w: 44 }, { t: 'Propietario', w: 34 }, { t: 'Tipo de gas', w: 22 }, { t: 'Capacidad', w: 20 }, { t: 'Estado', w: 14 }, { t: 'Almacén', w: 26 }],
      filas: items.map(i => [i.serie, i.serie, i.propietario, i.gas, i.capacidad, i.estado, i.almacen]),
      alertas: items.map(i => i.almacen === SIN_UBICACION),
      resumen: [
        buscando ? `Cilindros encontrados: ${items.length}` : `Total dentro de planta: ${items.length} cilindro(s)`,
        `Por tipo de gas: ${this.desglose(items.map(i => i.gas))}`,
        `De ELECTRAMETAL: ${propios} · De clientes: ${items.length - propios - deProv} · De proveedores: ${deProv}`,
        ...Array.from(porAlmacen.entries()).map(([alm, n]) => `${alm}: ${n}`)
      ],
      vista: {
        kpis: [
          { n: items.length, t: buscando ? 'Encontrados' : 'En planta' },
          { n: propios, t: 'ELECTRAMETAL' },
          { n: items.length - propios - deProv, t: 'Clientes' },
          { n: deProv, t: 'Proveedores' }
        ],
        gases: this.conteo(items.map(i => i.gas)),
        detalleTitulo: 'Ver por almacén',
        detalle: Array.from(porAlmacen.entries()).map(([alm, n]) => ({ k: alm, n }))
      },
      idxTitulo: 0,
      idxBarras: 1
    };
  }

  /** 3) Pruebas hidrostáticas vencidas o por vencer. */
  private repPh(): TablaReporte {
    const hoy = new Date();
    const meses = Number(this.fMeses) || 6;
    const limite = new Date(hoy.getFullYear(), hoy.getMonth() + meses + 1, 0, 23, 59, 59);
    let sinFecha = 0;

    const items: { serie: string; gas: string; propietario: string; ruc: string; provId: string; ph: string; venc: Date; vencida: boolean }[] = [];
    this.cilindros.forEach(c => {
      const m = /(\d{1,2})\s*\/\s*(\d{4})/.exec(String(c.ph || ''));
      if (!m || +m[1] < 1 || +m[1] > 12) { sinFecha++; return; }
      const venc = new Date(+m[2], +m[1], 0, 23, 59, 59);   // fin del mes indicado
      if (venc > limite) return;
      items.push({
        serie: c.numero_serie,
        gas: String(c.tipo_gas || '-').toUpperCase(),
        propietario: String(c.clientes?.nombre_razon_social || 'SIN CLIENTE').toUpperCase(),
        ruc: String(this.proveedorDe(c)?.ruc || c.clientes?.num_documento || ''),
        provId: this.proveedorDe(c)?.id || '',
        ph: `${String(+m[1]).padStart(2, '0')}/${m[2]}`,
        venc,
        vencida: venc < hoy
      });
    });

    const lista = items
      .filter(i => this.coincideElegido(i.propietario, i.ruc, i.provId))
      .sort((a, b) => a.venc.getTime() - b.venc.getTime());

    const estado = (i: { venc: Date; vencida: boolean }) => {
      if (i.vencida) return 'VENCIDA';
      const dias = Math.ceil((i.venc.getTime() - hoy.getTime()) / 86400000);
      return dias <= 60 ? `Vence en ${dias} día(s)` : `Vence en ${Math.round(dias / 30)} mes(es)`;
    };

    return {
      id: 'ph',
      titulo: 'Pruebas hidrostáticas vencidas o por vencer',
      subtitulo: `Vencidas y las que vencen en los próximos ${meses} mes(es)${this.sufijoElegido()}`,
      cols: [{ t: 'Serie', w: 32 }, { t: 'Tipo de gas', w: 32 }, { t: 'Propietario', w: 60 }, { t: 'PH (mes/año)', w: 26 }, { t: 'Estado', w: 32 }],
      filas: lista.map(i => [i.serie, i.gas, i.propietario, i.ph, estado(i)]),
      alertas: lista.map(i => i.vencida),
      resumen: [
        `Vencidas: ${lista.filter(i => i.vencida).length} · Por vencer: ${lista.filter(i => !i.vencida).length}`,
        `Sin fecha de PH registrada (no se pueden evaluar): ${sinFecha}`
      ],
      vista: {
        kpis: [
          { n: lista.filter(i => i.vencida).length, t: 'Vencidas', tono: 'alerta' },
          { n: lista.filter(i => !i.vencida).length, t: 'Por vencer' },
          { n: sinFecha, t: 'Sin fecha de PH' }
        ],
        gases: this.conteo(lista.map(i => i.gas))
      },
      idxTitulo: 0
    };
  }

  /** 4) Movimientos en un rango de fechas. */
  private repMovimientos(): TablaReporte {
    const desde = this.fDesde ? new Date(`${this.fDesde}T00:00:00`) : null;
    const hasta = this.fHasta ? new Date(`${this.fHasta}T23:59:59`) : null;
    const etiqueta = (t: TipoMov) => t === 'INGRESO' ? 'Ingreso' : t === 'SALIDA' ? 'Salida' : 'Recojo';

    const lista = this.movs
      .filter(m => (!desde || m.fecha >= desde) && (!hasta || m.fecha <= hasta))
      .filter(m => !this.fTipo || m.tipo === this.fTipo)
      .filter(m => this.coincideElegido(m.cliente, m.ruc))
      .sort((a, b) => b.fecha.getTime() - a.fecha.getTime());

    const cuenta = (t: TipoMov) => lista.filter(m => m.tipo === t).length;
    const gasDe = (m: Mov) => m.gas || this.cilindros.find(c => this.clave(c.numero_serie) === this.clave(m.serie))?.tipo_gas || '-';

    return {
      id: 'movimientos',
      titulo: 'Movimientos de cilindros',
      subtitulo: `Del ${this.fDesde ? this.fmtIso(this.fDesde) : 'inicio'} al ${this.fHasta ? this.fmtIso(this.fHasta) : 'hoy'}`
        + (this.fTipo ? ` · Solo ${etiqueta(this.fTipo as TipoMov).toLowerCase()}s` : '')
        + this.sufijoElegido(),
      cols: [{ t: 'Fecha y hora', w: 26 }, { t: 'Movimiento', w: 17 }, { t: 'Serie', w: 24 }, { t: 'Gas', w: 20 }, { t: 'Cliente', w: 30 }, { t: 'Almacén', w: 20 }, { t: 'Motivo', w: 30 }, { t: 'Hecho por', w: 15 }],
      filas: lista.map(m => [
        this.fmtFechaHora(m.fecha),
        etiqueta(m.tipo),
        m.serie,
        String(gasDe(m)).toUpperCase(),
        (m.cliente || '-').toUpperCase(),
        (m.almacen || '-').toUpperCase(),
        m.detalle || '-',
        m.usuario || '-'
      ]),
      alertas: lista.map(() => false),
      resumen: [
        `Total: ${lista.length} movimiento(s)`,
        `Ingresos: ${cuenta('INGRESO')} · Salidas: ${cuenta('SALIDA')} · Recojos: ${cuenta('RECOJO')}`
      ],
      vista: {
        kpis: [
          { n: lista.length, t: 'Movimientos' },
          { n: cuenta('INGRESO'), t: 'Ingresos' },
          { n: cuenta('SALIDA'), t: 'Salidas' },
          { n: cuenta('RECOJO'), t: 'Recojos' }
        ],
        gases: this.conteo(lista.map(m => String(gasDe(m)).toUpperCase()))
      },
      idxTitulo: 2
    };
  }

  /** Etiquetas de las columnas que no son el título (para la vista previa en tarjetas). */
  private cacheBarras = new Map<string, string>();

  /**
   * Código de barras (CODE128, solo el número de serie) como imagen, igual que en Historial de ingresos.
   * Se guarda en memoria para no regenerarlo. Devuelve '' si la serie no se puede codificar.
   */
  codigoBarrasDe(serie: string): string {
    const k = String(serie ?? '').trim();
    if (!k) return '';
    let img = this.cacheBarras.get(k);
    if (img === undefined) {
      try {
        const canvas = document.createElement('canvas');
        JsBarcode(canvas, k, {
          format: 'CODE128',
          width: 2,
          height: 60,
          displayValue: false,
          margin: 8,
          background: '#ffffff',
          lineColor: '#000000'
        });
        img = canvas.toDataURL('image/png');
      } catch {
        img = '';
      }
      this.cacheBarras.set(k, img);
    }
    return img;
  }

  columnasSecundarias(t: TablaReporte): { t: string; i: number }[] {
    return t.cols.map((c, i) => ({ t: c.t, i })).filter(c => c.i !== t.idxTitulo);
  }

  // =====================================================================
  //  FORMATOS DE FECHA
  // =====================================================================

  private isoLocal(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  private fmtIso(iso: string): string {
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  }

  private fmtCorta(d: Date): string {
    return d.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }

  private fmtHora(d: Date): string {
    return d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: true });
  }

  private fmtFechaHora(d: Date): string {
    return `${this.fmtCorta(d)} ${this.fmtHora(d)}`;
  }

  // =====================================================================
  //  PDF
  // =====================================================================

  private encabezado(doc: jsPDF, titulo: string, subtitulo?: string): number {
    const M = 14;
    let y = M + 5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text('ELECTRAMETAL NORPERÚ S.A.C.', M, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text(`Emitido: ${this.fmtFechaHora(new Date())}`, 210 - M, y, { align: 'right' });
    doc.text(`Impreso por: ${this.usuarioActual || 'Usuario no identificado'}`, 210 - M, y + 4.5, { align: 'right' });
    y += 7;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.text(titulo, M, y);
    y += 3;
    doc.setDrawColor(0, 168, 89);
    doc.setLineWidth(0.6);
    doc.line(M, y, 210 - M, y);
    y += 6;
    if (subtitulo) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(100, 116, 139);
      doc.text(subtitulo, M, y);
      doc.setTextColor(0, 0, 0);
      y += 6;
    }
    return y;
  }

  /** Dibuja una tabla con encabezado verde claro que se repite en cada página. */
  private dibujarTabla(doc: jsPDF, y: number, cols: { t: string; w: number }[], filas: string[][], alertas?: boolean[], idxBarras = -1): number {
    const M = 14;
    const W = 182;

    const cabecera = () => {
      doc.setFillColor(230, 247, 239);
      doc.rect(M, y - 4.5, W, 7, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(0, 0, 0);
      let x = M + 2;
      cols.forEach(c => { doc.text(c.t, x, y); x += c.w; });
      y += 6;
    };
    cabecera();

    filas.forEach((fila, idx) => {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      const celdas = fila.map((v, i) => i === idxBarras ? [''] : doc.splitTextToSize(String(v ?? ''), cols[i].w - 3) as string[]);
      const lineas = Math.max(...celdas.map(c => c.length), 1);
      const alto = Math.max(lineas * 4 + 2, idxBarras >= 0 ? 11 : 0);

      if (y + alto > 280) {
        doc.addPage();
        y = 20;
        cabecera();
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
      }

      if (alertas && alertas[idx]) doc.setTextColor(185, 28, 28);
      let x = M + 2;
      celdas.forEach((c, i) => {
        if (i === idxBarras) {
          const img = this.codigoBarrasDe(fila[i]);
          if (img) {
            doc.addImage(img, 'PNG', x, y - 2.5, cols[i].w - 3, 7);
          } else {
            doc.text('-', x, y);
          }
        } else {
          doc.text(c, x, y);
        }
        x += cols[i].w;
      });
      doc.setTextColor(0, 0, 0);

      y += alto;
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.2);
      doc.line(M, y - 3, M + W, y - 3);
    });

    return y;
  }

  private numerarPaginas(doc: jsPDF) {
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      doc.setPage(i);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(`Página ${i} de ${n}`, 105, 290, { align: 'center' });
    }
    doc.setTextColor(0, 0, 0);
  }

  private pdfTabla(t: TablaReporte): jsPDF {
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    let y = this.encabezado(doc, t.titulo, t.subtitulo);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    t.resumen.forEach(linea => {
      doc.text(`• ${linea}`, 14, y);
      y += 5;
    });
    y += 4;

    if (t.filas.length === 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      doc.text('No hay registros con estos filtros.', 14, y);
    } else {
      this.dibujarTabla(doc, y, t.cols, t.filas, t.alertas, t.idxBarras ?? -1);
    }

    this.numerarPaginas(doc);
    return doc;
  }

  private pdfCilindro(c: any, movs: Mov[], sit: Situacion): jsPDF {
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    let y = this.encabezado(doc, 'Reporte de cilindro');

    const fila = (etiqueta: string, valor: string) => {
      const lineas: string[] = doc.splitTextToSize(valor || '-', 182 - 46);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.text(`${etiqueta}:`, 14, y);
      doc.setFont('helvetica', 'normal');
      doc.text(lineas, 60, y);
      y += lineas.length * 5 + 1;
    };

    // Situación actual
    const dias = sit.mov ? Math.floor((Date.now() - sit.mov.fecha.getTime()) / 86400000) : 0;
    const situacion =
      sit.estado === 'SIN' || !sit.mov ? 'Sin movimientos registrados'
        : sit.estado === 'FUERA'
          ? `FUERA de planta · lo tiene ${(sit.mov.cliente || 'un cliente sin nombre').toUpperCase()} desde el ${this.fmtCorta(sit.mov.fecha)} (${dias} día(s))`
          : `DENTRO de planta · ${sit.mov.almacen || 'almacén sin especificar'} desde el ${this.fmtCorta(sit.mov.fecha)}`;

    fila('N° de serie', String(c.numero_serie || '-'));
    fila('Situación actual', situacion);
    y += 3;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text('Características', 14, y);
    y += 6;
    fila('Tipo de gas', String(c.tipo_gas || '-').toUpperCase());
    fila('Propietario', String(c.clientes?.nombre_razon_social || 'SIN CLIENTE').toUpperCase());
    fila('Documento', `${c.clientes?.tipo_documento || 'DOC'}: ${c.clientes?.num_documento || '-'}`);
    fila('Marca', c.marca || '-');
    fila('Año de fabricación', c.anio_fabricacion || '-');
    fila('Capacidad', this.capacidadDe(c));
    fila('Unidad de medida', c.unidad_medida || '-');
    fila('Peso', c.peso ? `${c.peso} kg` : '-');
    fila('Diámetro', c.ancho_diametro ? `${c.ancho_diametro} cm` : '-');
    fila('Altura', c.largo_altura ? `${c.largo_altura} cm` : '-');
    fila('Color', c.color || '-');
    fila('Prueba hidrostática (PH)', c.ph || '-');
    fila('Fecha de última P.H', c.fecha_ph ? this.fmtIso(String(c.fecha_ph).slice(0, 10)) : '-');
    fila('Código de producto', this.codigoDe(c));
    fila('Estado del cilindro', this.estadoDe(c));
    fila('Procedencia', c.procedencia || '-');
    y += 4;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text(`Historial de movimientos (${movs.length})`, 14, y);
    y += 6;

    if (movs.length === 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      doc.text('Este cilindro todavía no tiene ingresos, salidas ni recojos.', 14, y);
    } else {
      // Cronológico (del primero al último)
      const cron = [...movs].sort((a, b) => a.fecha.getTime() - b.fecha.getTime());
      this.dibujarTabla(
        doc, y,
        [{ t: 'Fecha y hora', w: 34 }, { t: 'Movimiento', w: 42 }, { t: 'Detalle', w: 74 }, { t: 'Hecho por', w: 32 }],
        cron.map(m => [this.fmtFechaHora(m.fecha), this.tituloMov(m), this.descripcionMov(m), m.usuario || '-'])
      );
    }

    this.numerarPaginas(doc);
    return doc;
  }

  // ---- Vista previa: se ve el reporte antes de descargarlo, imprimirlo o pasarlo a Excel ----

  vpAbierta = false;
  vp: {
    origen: 'tabla' | 'cilindro';
    modo: 'pdf' | 'imprimir' | 'excel';
    titulo: string;
    subtitulo: string;
    resumen: string[];
    vista: VistaResumen | null;
    idxTitulo: number;
    idxBarras: number;
    situacion: string;
    carac: { t: string; v: string }[];
    cols: string[];
    filas: string[][];
    alertas: boolean[];
    total: number;
    limite: number;
  } | null = null;

  abrirVistaPrevia(origen: 'tabla' | 'cilindro', modo: 'pdf' | 'imprimir' | 'excel') {
    const LIMITE = 300;

    if (origen === 'tabla') {
      const t = this.tabla;
      if (!t) return;
      const ib = t.idxBarras ?? -1;
      const quitar = modo === 'excel' && ib >= 0;   // en Excel la serie ya sale en su columna
      this.vp = {
        origen, modo,
        titulo: t.titulo,
        subtitulo: t.subtitulo,
        resumen: t.resumen,
        vista: t.vista,
        idxTitulo: t.idxTitulo,
        situacion: '',
        carac: [],
        idxBarras: quitar ? -1 : ib,
        cols: t.cols.map(x => x.t).filter((_, i) => !(quitar && i === ib)),
        filas: t.filas.slice(0, LIMITE).map(f => quitar ? f.filter((_, i) => i !== ib) : f),
        alertas: t.alertas.slice(0, LIMITE),
        total: t.filas.length,
        limite: LIMITE
      };
    } else {
      const c = this.sel;
      if (!c) return;
      const cron = [...this.selMovs].sort((a, b) => a.fecha.getTime() - b.fecha.getTime());
      const det = this.detalleSituacion();
      this.vp = {
        origen, modo,
        titulo: 'Reporte de cilindro',
        subtitulo: String(c.numero_serie || ''),
        resumen: [],
        vista: null,
        idxTitulo: 0,
        idxBarras: -1,
        situacion: this.textoSituacion() + (det ? ' · ' + det : ''),
        carac: [
          { t: 'Tipo de gas', v: String(c.tipo_gas || '-').toUpperCase() },
          { t: 'Propietario', v: String(c.clientes?.nombre_razon_social || 'SIN CLIENTE').toUpperCase() },
          { t: 'Documento', v: `${c.clientes?.tipo_documento || 'DOC'}: ${c.clientes?.num_documento || '-'}` },
          { t: 'Marca', v: c.marca || '-' },
          { t: 'Año de fabricación', v: c.anio_fabricacion || '-' },
          { t: 'Capacidad', v: this.capacidadDe(c) },
          { t: 'Peso', v: c.peso ? `${c.peso} kg` : '-' },
          { t: 'Color', v: c.color || '-' },
          { t: 'Prueba hidrostática (PH)', v: c.ph || '-' },
          { t: 'Fecha de última P.H', v: c.fecha_ph ? this.fmtIso(String(c.fecha_ph).slice(0, 10)) : '-' },
          { t: 'Código de producto', v: this.codigoDe(c) },
          { t: 'Estado del cilindro', v: this.estadoDe(c) },
          { t: 'Procedencia', v: c.procedencia || '-' }
        ],
        cols: ['Fecha y hora', 'Movimiento', 'Detalle', 'Hecho por'],
        filas: cron.slice(0, LIMITE).map(m => [this.fmtFechaHora(m.fecha), this.tituloMov(m), this.descripcionMov(m), m.usuario || '-']),
        alertas: [],
        total: cron.length,
        limite: LIMITE
      };
    }
    this.vpAbierta = true;
  }

  /** En celular, los reportes de tabla (PDF / imprimir) se ven como tarjetas; Excel y cilindro mantienen la tabla. */
  get vpTarjetas(): boolean {
    return !!this.vp && this.vp.origen === 'tabla' && this.vp.modo !== 'excel';
  }

  vpColumnas(): { t: string; i: number }[] {
    const v = this.vp;
    if (!v) return [];
    return v.cols.map((t, i) => ({ t, i })).filter(c => c.i !== v.idxTitulo);
  }

  esLargo(valor: string): boolean {
    return (valor || '').length > 22;
  }

  get vpTextoAccion(): string {
    return this.vp?.modo === 'imprimir' ? 'IMPRIMIR' : this.vp?.modo === 'excel' ? 'DESCARGAR EXCEL' : 'DESCARGAR PDF';
  }

  get vpTitulo(): string {
    return this.vp?.modo === 'excel' ? 'Vista previa del Excel' : this.vp?.modo === 'imprimir' ? 'Vista previa para imprimir' : 'Vista previa del PDF';
  }

  /** Después de ver el reporte, se hace lo que se eligió: descargar, imprimir o pasarlo a Excel. */
  confirmarVistaPrevia() {
    const v = this.vp;
    if (!v) return;
    this.vpAbierta = false;
    if (v.origen === 'tabla') {
      if (v.modo === 'excel') this.descargarExcel();
      else if (v.modo === 'imprimir') this.imprimirReporte();
      else this.descargarPdf();
    } else {
      if (v.modo === 'imprimir') this.imprimirCilindro();
      else this.descargarCilindroPdf();
    }
  }

  cerrarVistaPrevia() {
    this.vpAbierta = false;
  }

  // ---- Acciones de los botones ----

  private nombreArchivo(base: string): string {
    return base.replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  descargarCilindroPdf() {
    if (!this.sel) return;
    this.archivos.exportarPdf(
      this.pdfCilindro(this.sel, this.selMovs, this.selSit),
      `reporte_${this.nombreArchivo(this.sel.numero_serie)}.pdf`
    );
  }

  imprimirCilindro() {
    if (!this.sel) return;
    this.archivos.imprimirPdf(
      this.pdfCilindro(this.sel, this.selMovs, this.selSit),
      `reporte_${this.nombreArchivo(this.sel.numero_serie)}.pdf`
    );
  }

  descargarPdf() {
    if (!this.tabla) return;
    this.archivos.exportarPdf(this.pdfTabla(this.tabla), `reporte_${this.tabla.id}_${this.isoLocal(new Date())}.pdf`);
  }

  imprimirReporte() {
    if (!this.tabla) return;
    this.archivos.imprimirPdf(this.pdfTabla(this.tabla), `reporte_${this.tabla.id}_${this.isoLocal(new Date())}.pdf`);
  }

  /** Excel: se baja como CSV con ";" y acentos correctos, y Excel lo abre directo. */
  descargarExcel() {
    const t = this.tabla;
    if (!t) return;
    const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const ib = t.idxBarras ?? -1;   // la columna del código de barras se omite (la serie ya va en su columna)
    const lineas = [
      t.cols.filter((_, i) => i !== ib).map(c => esc(c.t)).join(';'),
      ...t.filas.map(f => f.filter((_, i) => i !== ib).map(esc).join(';'))
    ];
    this.archivos.exportarTexto('\uFEFF' + lineas.join('\r\n'), `reporte_${t.id}_${this.isoLocal(new Date())}.csv`);
  }
}