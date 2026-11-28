import { Component, OnInit, CUSTOM_ELEMENTS_SCHEMA, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  ToastController, AlertController,
  IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent,
  IonButton, IonIcon, IonSelect, IonSelectOption, IonCheckbox, IonInput, IonModal, IonFooter
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  checkmark, checkmarkCircle, searchOutline, qrCodeOutline, addCircleOutline,
  trashOutline, carOutline, navigateOutline, locationOutline, warningOutline,
  flagOutline, playOutline, checkmarkDoneCircleOutline, addOutline, arrowBackOutline, documentTextOutline,
  closeOutline, downloadOutline, shareSocialOutline, createOutline, listOutline
} from 'ionicons/icons';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
// Ajusta esta ruta si tu environment está en otro lugar
import { environment } from '../../environments/environment';
import { obtenerEstado, estaDentro, normalizarSerie } from '../services/cilindro-estado';
import { ExportadorArchivosService } from '../services/exportador-archivos';

interface CilindroCarga {
  detalleId?: number;          // id de la fila en recojo_proveedor_cilindros
  id?: number;                 // id del cilindro en la tabla cilindros
  numero_serie: string;
  tipo_gas: string;
  estado: 'LLENO' | 'VACIO';
  motivo?: string;
  propietario_tipo?: string;
  propietario_nombre?: string;
  verificado: boolean;
}

interface EventoRuta {
  hora: Date;
  mensaje: string;
  esDesperfecto?: boolean;
  latitud?: number | null;
  longitud?: number | null;
}

type EstadoTransporte =
  | 'PENDIENTE'
  | 'CARGADO'
  | 'EN_RUTA'
  | 'DESPERFECTO'
  | 'EN_VERIFICACION'
  | 'COMPLETADO';

const ETIQUETAS_ESTADO: Record<string, string> = {
  PENDIENTE: 'Registrando cilindros en proveedor',
  CARGADO: 'Cargado en movilidad',
  EN_RUTA: 'En movimiento / En ruta',
  DESPERFECTO: 'Detenido por desperfecto',
  EN_VERIFICACION: 'En almacén, verificando cilindros',
  COMPLETADO: 'Ingresado en almacén'
};

@Component({
  selector: 'app-recojo-proveedor',
  templateUrl: './recojo-proveedor.html',
  styleUrls: ['./recojo-proveedor.scss'],
  // Estilos de la vista previa del reporte: van aquí para que funcionen aunque el .scss no se haya actualizado
  styles: [`
    .modal-reporte { --width: 100%; --height: 100%; }
    @media (min-width: 768px) {
      .modal-reporte { --width: 760px; --max-width: 95vw; --height: 92vh; --border-radius: 14px; }
    }

    .hoja {
      background: #fff; color: #000; border: 1px solid #cbd5e1; border-radius: 8px;
      padding: 16px; font-size: 13px; line-height: 1.4;
    }
    .hoja .hoja-cab {
      display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;
      padding-bottom: 10px; border-bottom: 1.5px solid #000;
    }
    .hoja .hoja-cab strong { display: block; font-size: 14px; }
    .hoja .hoja-cab small { font-size: 12px; }
    .hoja .hoja-num { flex-shrink: 0; text-align: center; padding: 6px 10px; border: 1.5px solid #000; }
    .hoja .hoja-num span { display: block; font-size: 10px; font-weight: 800; }
    .hoja .hoja-num strong { font-size: 14px; }

    .hoja .hoja-titulo { margin: 14px 0 12px; text-align: center; font-size: 14px; font-weight: 800; }

    .hoja .hoja-datos {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 10px 16px; margin-bottom: 12px;
    }
    .hoja .hoja-datos div { font-size: 13px; word-break: break-word; }
    .hoja .hoja-datos span { display: block; font-size: 10px; font-weight: 800; text-transform: uppercase; }

    .hoja .hoja-etapas {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
      gap: 8px; padding: 8px; margin-bottom: 14px; border: 1px solid #000;
    }
    .hoja .hoja-etapas div { font-size: 11.5px; }
    .hoja .hoja-etapas span { display: block; font-size: 10px; font-weight: 800; text-transform: uppercase; }

    .hoja .hoja-sub { margin: 14px 0 6px; font-size: 12px; font-weight: 800; }

    .hoja .hoja-tabla { overflow-x: auto; -webkit-overflow-scrolling: touch; }
    .hoja .hoja-tabla table { width: 100%; min-width: 560px; border-collapse: collapse; }
    .hoja .hoja-tabla th, .hoja .hoja-tabla td {
      border: 1px solid #000; padding: 5px 6px; text-align: left; font-size: 12px; vertical-align: top;
    }
    .hoja .hoja-tabla th { font-size: 11px; font-weight: 800; background: #f1f5f9; }

    .hoja .hoja-totales { display: flex; flex-wrap: wrap; gap: 6px 24px; margin: 12px 0 0; }
    .hoja .hoja-incidencia { margin: 0 0 4px; font-size: 12px; }

    .hoja .hoja-firmas { display: flex; justify-content: space-around; gap: 16px; margin-top: 44px; }
    .hoja .hoja-firmas div {
      flex: 1; max-width: 240px; padding-top: 6px; border-top: 1px solid #000;
      text-align: center; font-size: 11px;
    }

    .btn-en-proveedor { margin: 8px 0 0; --border-radius: 10px; font-weight: 700; }
    .panel-proveedor {
      margin-top: 8px; border: 1px solid #cbd5e1; border-radius: 12px; background: #f8fafc; overflow: hidden;
    }
    .panel-proveedor .pp-cab {
      display: flex; justify-content: space-between; align-items: center; gap: 8px;
      padding: 8px 12px; background: #eef2f7; font-size: 12px; font-weight: 800;
    }
    .panel-proveedor .pp-cab ion-button { margin: 0; --border-radius: 8px; height: 30px; font-size: 11px; font-weight: 800; }
    .panel-proveedor .pp-vacio { padding: 12px; font-size: 12.5px; color: #475569; text-align: center; }
    .panel-proveedor .pp-lista { max-height: 260px; overflow-y: auto; -webkit-overflow-scrolling: touch; }
    .panel-proveedor .pp-item {
      display: flex; justify-content: space-between; align-items: center; gap: 8px;
      padding: 8px 12px; border-top: 1px solid #e2e8f0;
    }
    .panel-proveedor .pp-item strong { display: block; font-size: 13px; }
    .panel-proveedor .pp-item small { display: block; font-size: 11px; color: #64748b; }
    .panel-proveedor .pp-item ion-button { margin: 0; flex-shrink: 0; --border-radius: 8px; height: 30px; font-size: 11px; font-weight: 800; }

    .acciones-reporte {
      display: flex; gap: 10px; padding: 10px 16px calc(10px + env(safe-area-inset-bottom));
      background: #fff; border-top: 1px solid #e2e8f0;
    }
    .acciones-reporte ion-button { flex: 1; margin: 0; height: 46px; font-weight: 800; --border-radius: 10px; }
  `],
  standalone: true,
  imports: [
    CommonModule, FormsModule,
    IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent,
    IonButton, IonIcon, IonSelect, IonSelectOption, IonCheckbox, IonInput, IonModal, IonFooter
  ],
  schemas: [CUSTOM_ELEMENTS_SCHEMA]
})
export class RecojoProveedorPage implements OnInit {
  // Si ya tienes un servicio de Supabase en tu proyecto, reemplaza esta línea por tu servicio
  private supabase: SupabaseClient = createClient(
    environment.supabaseUrl,
    environment.supabaseKey
  );

  /**
   * Pon en true SOLO si ejecutaste en Supabase:
   *   ALTER TABLE public.cilindros ADD COLUMN IF NOT EXISTS estado_llenado TEXT;
   * Al registrar el ingreso, los cilindros quedarán marcados como LLENO o VACIO.
   */
  private readonly USAR_ESTADO_LLENADO = false;

  razonSocial = 'ELECTRAMETAL NORPERÚ S.A.C.';
  rucEmpresa = '20536193805';

  listaProveedores: any[] = [];
  listaAlmacenes: any[] = [];
  cargandoDatos = false;
  buscando = false;
  guardando = false;
  obteniendoUbicacion = false;

  // Recojo guardado en la base de datos (null = todavía no se creó)
  recojoId: number | null = null;
  numeroRecojo = 1;   // número correlativo que se muestra (1, 2, 3...), distinto del id de la base
  recojosEnCurso: any[] = [];

  // Pantalla: lista de recojos (principal) o detalle de un recojo
  vista: 'lista' | 'recojo' = 'lista';
  tabLista: 'curso' | 'historial' = 'curso';
  fechaHistorial: string = this.fechaHoyISO();   // formato AAAA-MM-DD
  historial: any[] = [];
  cargandoHistorial = false;
  listaExpandida = false;
  fechasEtapas: { creado?: Date; carga?: Date; traslado?: Date; llegada?: Date; ingreso?: Date } = {};

  // Pueden ser texto o número según el tipo de `id` en Supabase
  proveedorSeleccionadoId: string | number = '';
  almacenDestinoId: string | number = '';

  condicionesEnvio = { llenado: true, ph: false, cambioValvula: false };

  serieBusqueda: string = '';
  // Registro en bloque: cada cilindro escaneado se agrega solo (como LLENO), sin confirmar uno por uno.
  // Se desmarca solo para registrar un cilindro VACÍO (pide motivo).
  registroEnBloque = true;
  // Corrección: reabre la lista de cilindros de un recojo ya informado (cargado / en ruta) para agregar o quitar.
  editandoCarga = false;
  @ViewChild('inputSerie') inputSerie?: IonInput;
  cilindroActual: any = null;
  estadoRecogido: 'LLENO' | 'VACIO' = 'LLENO';
  motivoVacio: string = '';
  listaCilindrosCargados: CilindroCarga[] = [];

  estadoTransporte: EstadoTransporte = 'PENDIENTE';
  ubicacionActualTexto: string = '';
  bitacoraRuta: EventoRuta[] = [];

  pasos = ['Recojo', 'Carga', 'En ruta', 'Ingreso'];

  constructor(
    private toastCtrl: ToastController,
    private alertCtrl: AlertController,
    private archivos: ExportadorArchivosService
  ) {
    addIcons({
      checkmark, checkmarkCircle, searchOutline, qrCodeOutline, addCircleOutline,
      trashOutline, carOutline, navigateOutline, locationOutline, warningOutline,
      flagOutline, playOutline, checkmarkDoneCircleOutline, addOutline, arrowBackOutline, documentTextOutline,
      closeOutline, downloadOutline, shareSocialOutline, createOutline, listOutline
    });
  }

  async ngOnInit() {
    await this.cargarDatosIniciales();
    await this.cargarRecojosEnCurso();
  }

  // ───────────── Datos desde Supabase ─────────────

  async cargarDatosIniciales() {
    this.cargandoDatos = true;
    try {
      const [prov, alm] = await Promise.all([
        this.supabase.from('proveedores').select('*').order('razon_social', { ascending: true }),
        this.supabase.from('almacenes').select('*').order('nombre', { ascending: true })
      ]);

      if (prov.error) throw prov.error;
      if (alm.error) throw alm.error;

      this.listaProveedores = prov.data || [];
      this.listaAlmacenes = alm.data || [];
    } catch (e: any) {
      console.error(e);
      this.mostrarToast('No se pudieron cargar proveedores y almacenes.', 'danger');
    } finally {
      this.cargandoDatos = false;
    }
  }

  // ───────────── Retomar recojos en curso ─────────────

  /** Lista los recojos que todavía no terminaron (para continuarlos). */
  async cargarRecojosEnCurso() {
    try {
      const { data, error } = await this.supabase
        .from('recojos_proveedor')
        .select('id, created_at, estado, proveedor_id')
        .neq('estado', 'COMPLETADO')
        .order('created_at', { ascending: false });

      if (error) throw error;

      this.recojosEnCurso = (data || []).map((r: any) => ({
        id: r.id,
        estado: r.estado,
        etiqueta: ETIQUETAS_ESTADO[r.estado] || r.estado,
        fecha: new Date(r.created_at),
        proveedor:
          this.listaProveedores.find(p => String(p.id) === String(r.proveedor_id))?.razon_social ||
          'Sin proveedor'
      }));

      const nums = await this.numerarPorDia(this.recojosEnCurso.map(r => r.fecha));
      this.recojosEnCurso.forEach(r => (r.numero = nums.get(r.id) ?? r.id));
    } catch (e) {
      console.error('Error al leer recojos en curso:', e);
      this.recojosEnCurso = [];
    }
  }

  async abrirRecojo(r: any, numero?: number) {
    const ok = await this.cargarRecojo(r.id);
    if (ok) {
      if (numero) this.numeroRecojo = numero;
      this.vista = 'recojo';
    }
  }

  /** Desde la lista: abre el recojo ya en modo edición (proveedor, condiciones, almacén y cilindros). */
  async editarRecojo(r: any, ev: Event, numero?: number) {
    ev.stopPropagation();
    await this.abrirRecojo(r, numero);
    if (this.vista === 'recojo' && this.estadoTransporte !== 'PENDIENTE' && this.estadoTransporte !== 'COMPLETADO') {
      this.editandoCarga = true;
    }
  }

  /** Carga un recojo guardado y deja la pantalla en el paso donde se quedó. */
  private async cargarRecojo(id: number): Promise<boolean> {
    try {
      const [cab, det, bit] = await Promise.all([
        this.supabase.from('recojos_proveedor').select('*').eq('id', id).single(),
        this.supabase.from('recojo_proveedor_cilindros').select('*').eq('recojo_id', id)
          .order('created_at', { ascending: true }),
        this.supabase.from('recojo_proveedor_bitacora').select('*').eq('recojo_id', id)
          .order('created_at', { ascending: false })
      ]);

      if (cab.error) throw cab.error;
      if (det.error) throw det.error;
      if (bit.error) throw bit.error;

      const r: any = cab.data;
      this.recojoId = r.id;
      this.proveedorSeleccionadoId = r.proveedor_id ?? '';
      this.almacenDestinoId = r.almacen_destino_id ?? '';
      this.condicionesEnvio = {
        llenado: !!r.cond_llenado,
        ph: !!r.cond_ph,
        cambioValvula: !!r.cond_cambio_valvula
      };
      this.estadoTransporte = r.estado as EstadoTransporte;
      this.editandoCarga = false;
      this.listaExpandida = false;
      this.fechasEtapas = {
        creado: r.created_at ? new Date(r.created_at) : undefined,
        carga: r.fecha_carga ? new Date(r.fecha_carga) : undefined,
        traslado: r.fecha_inicio_traslado ? new Date(r.fecha_inicio_traslado) : undefined,
        llegada: r.fecha_llegada ? new Date(r.fecha_llegada) : undefined,
        ingreso: r.fecha_ingreso ? new Date(r.fecha_ingreso) : undefined
      };

      this.listaCilindrosCargados = (det.data || []).map((d: any) => ({
        detalleId: d.id,
        id: d.cilindro_id ?? undefined,
        numero_serie: d.numero_serie,
        tipo_gas: d.tipo_gas || '',
        estado: d.estado_recogido,
        motivo: d.motivo || undefined,
        propietario_tipo: d.propietario_tipo || undefined,
        propietario_nombre: d.propietario_nombre || undefined,
        verificado: !!d.verificado
      }));

      this.bitacoraRuta = (bit.data || []).map((b: any) => ({
        hora: new Date(b.created_at),
        mensaje: b.mensaje,
        esDesperfecto: !!b.es_desperfecto,
        latitud: b.latitud,
        longitud: b.longitud
      }));

      this.cilindroActual = null;
      this.serieBusqueda = '';
      this.ubicacionActualTexto = '';
      this.cilindrosEnProveedor = [];
      this.panelProveedorAbierto = false;
      return true;
    } catch (e) {
      console.error(e);
      this.mostrarToast('No se pudo abrir el recojo.', 'danger');
      return false;
    }
  }

  // ───────────── Guardado en Supabase ─────────────

  /** Crea el recojo la primera vez; las siguientes actualiza proveedor y condiciones. */
  private async asegurarRecojo(): Promise<number> {
    const cabecera = {
      proveedor_id: this.proveedorSeleccionadoId || null,
      cond_llenado: this.condicionesEnvio.llenado,
      cond_ph: this.condicionesEnvio.ph,
      cond_cambio_valvula: this.condicionesEnvio.cambioValvula
    };

    if (this.recojoId) {
      await this.actualizarRecojo(cabecera);
      return this.recojoId;
    }

    const { data: auth } = await this.supabase.auth.getUser();
    const { data, error } = await this.supabase
      .from('recojos_proveedor')
      .insert({
        ...cabecera,
        estado: 'PENDIENTE',
        registrado_por_email: auth?.user?.email || null
      })
      .select('id, created_at')
      .single();

    if (error) throw error;
    this.recojoId = data.id;
    const nums = await this.numerarPorDia([new Date(data.created_at)]);
    this.numeroRecojo = nums.get(data.id) ?? 1;
    this.fechasEtapas.creado = new Date(data.created_at);
    return data.id;
  }

  private async actualizarRecojo(campos: Record<string, any>) {
    if (!this.recojoId) return;
    const { error } = await this.supabase
      .from('recojos_proveedor')
      .update(campos)
      .eq('id', this.recojoId);
    if (error) throw error;
  }

  private errorGuardado(e: any) {
    console.error(e);
    const detalle = (e as any)?.message ? `: ${(e as any).message}` : '.';
    this.mostrarToast(`No se pudo guardar en la base de datos${detalle}`, 'danger');
  }

  // ───────────── Getters ─────────────

  get pasoActual(): number {
    switch (this.estadoTransporte) {
      case 'PENDIENTE': return 0;
      case 'CARGADO': return 1;
      case 'EN_RUTA':
      case 'DESPERFECTO': return 2;
      case 'EN_VERIFICACION': return 3;
      default: return 4;
    }
  }

  get totalLlenos(): number {
    return this.listaCilindrosCargados.filter(c => c.estado === 'LLENO').length;
  }
  get totalVacios(): number {
    return this.listaCilindrosCargados.filter(c => c.estado === 'VACIO').length;
  }
  get totalVerificados(): number {
    return this.listaCilindrosCargados.filter(c => c.verificado).length;
  }
  get todosVerificados(): boolean {
    return this.listaCilindrosCargados.length > 0 &&
      this.totalVerificados === this.listaCilindrosCargados.length;
  }
  get hayCondicionEnvio(): boolean {
    const c = this.condicionesEnvio;
    return c.llenado || c.ph || c.cambioValvula;
  }
  get registroBloqueado(): boolean {
    return this.estadoTransporte !== 'PENDIENTE';
  }
  /** Se pueden agregar/quitar cilindros: antes de informar la carga, o al corregirla. */
  get puedeEditarCilindros(): boolean {
    return !this.registroBloqueado || this.editandoCarga;
  }
  /** Se puede editar la lista hasta que se registre el ingreso (también durante la verificación en almacén). */
  get puedeReabrir(): boolean {
    return !this.editandoCarga &&
      (this.estadoTransporte === 'CARGADO' || this.estadoTransporte === 'EN_RUTA' ||
       this.estadoTransporte === 'DESPERFECTO' || this.estadoTransporte === 'EN_VERIFICACION');
  }
  get nombreProveedor(): string {
    return this.listaProveedores.find(p => String(p.id) === String(this.proveedorSeleccionadoId))?.razon_social || '';
  }
  get nombreAlmacen(): string {
    return this.listaAlmacenes.find(a => String(a.id) === String(this.almacenDestinoId))?.nombre || '';
  }
  get claseProp(): string {
    return 'owner-' + String(this.cilindroActual?.propietario_tipo || 'SIN DEFINIR').replace(/\s+/g, '_');
  }
  get claseGas(): string {
    return this.obtenerClaseGas(this.cilindroActual?.tipo_gas);
  }
  private get textoCondiciones(): string {
    const c = this.condicionesEnvio;
    const l: string[] = [];
    if (c.llenado) l.push('Llenado');
    if (c.ph) l.push('Prueba Hidrostática');
    if (c.cambioValvula) l.push('Cambio de válvula');
    return l.join(', ');
  }

  // ───────────── Cilindros que tiene el proveedor (según el historial de salida) ─────────────

  cilindrosEnProveedor: { serie: string; gas: string; fecha: Date | null; condiciones: string }[] = [];
  cargandoEnProveedor = false;
  panelProveedorAbierto = false;
  private tokenCargaProveedor = 0;

  /** Los del proveedor que todavía no se agregaron a este recojo. */
  get pendientesDelProveedor() {
    const ya = new Set(this.listaCilindrosCargados.map(c => normalizarSerie(c.numero_serie)));
    return this.cilindrosEnProveedor.filter(c => !ya.has(normalizarSerie(c.serie)));
  }

  /** Al cambiar el proveedor se vuelve a calcular qué cilindros tiene. */
  async cambiarProveedor(valor: string | number) {
    this.proveedorSeleccionadoId = valor;
    this.cilindroActual = null;
    this.cilindrosEnProveedor = [];
    if (!valor) { this.panelProveedorAbierto = false; return; }
    await this.cargarCilindrosDelProveedor();
  }

  alternarPanelProveedor() {
    this.panelProveedorAbierto = !this.panelProveedorAbierto;
    if (this.panelProveedorAbierto && this.cilindrosEnProveedor.length === 0 && !this.cargandoEnProveedor) {
      this.cargarCilindrosDelProveedor();
    }
  }

  /**
   * Cilindros que siguen en el proveedor elegido: salieron hacia él (salida_cilindros),
   * su última salida fue a ese proveedor y no figuran dentro de un almacén de Electrametal.
   */
  async cargarCilindrosDelProveedor() {
    if (!this.proveedorSeleccionadoId) return;
    const token = ++this.tokenCargaProveedor;
    this.cargandoEnProveedor = true;
    try {
      const { data, error } = await this.supabase
        .from('salida_cilindros')
        .select('created_at, cilindros_egresados')
        .contains('cilindros_egresados', JSON.stringify([{ destino_proveedor_id: this.proveedorSeleccionadoId }]))
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;

      // Candidatos: la salida más reciente de cada serie hacia este proveedor
      const candidatos = new Map<string, { serie: string; gas: string; fecha: Date | null; condiciones: string }>();
      for (const sal of data || []) {
        const lista: any[] = Array.isArray(sal.cilindros_egresados) ? sal.cilindros_egresados : [];
        for (const c of lista) {
          if (c?.destino_tipo !== 'PROVEEDOR') continue;
          if (String(c?.destino_proveedor_id) !== String(this.proveedorSeleccionadoId)) continue;
          const serie = String(c?.numero_serie || '').trim();
          const clave = normalizarSerie(serie);
          if (!serie || candidatos.has(clave)) continue;
          candidatos.set(clave, {
            serie,
            gas: String(c?.tipo_gas || ''),
            fecha: sal.created_at ? new Date(sal.created_at) : null,
            condiciones: Array.isArray(c?.condiciones_envio) ? c.condiciones_envio.join(', ').replace('CAMBIO_VALVULA', 'Cambio de válvula') : ''
          });
        }
      }

      // Se descartan los que ya volvieron a un almacén o salieron después hacia otro destino
      const lista = Array.from(candidatos.values());
      const vigentes: typeof lista = [];
      for (let i = 0; i < lista.length; i += 8) {
        const lote = lista.slice(i, i + 8);
        const res = await Promise.all(lote.map(async c => {
          const ubic = await this.ubicacionEnNuestrosAlmacenes({ numero_serie: c.serie });
          if (ubic.dentro) return null;
          const ok = await this.validarEnProveedorElegido(c.serie);
          return ok.ok ? c : null;
        }));
        res.forEach(r => { if (r) vigentes.push(r); });
      }

      if (token !== this.tokenCargaProveedor) return;   // el proveedor cambió mientras se calculaba
      this.cilindrosEnProveedor = vigentes;
    } catch (e) {
      console.error('Error al leer los cilindros del proveedor:', e);
      if (token === this.tokenCargaProveedor) this.cilindrosEnProveedor = [];
      this.mostrarToast('No se pudieron leer los cilindros del proveedor.', 'danger');
    } finally {
      if (token === this.tokenCargaProveedor) this.cargandoEnProveedor = false;
    }
  }

  /** Agrega uno de la lista del proveedor al recojo (como LLENO, igual que al escanear en bloque). */
  async agregarDelProveedor(serie: string) {
    const previo = this.registroEnBloque;
    this.registroEnBloque = true;
    this.serieBusqueda = serie;
    try {
      await this.buscarCilindro();
    } finally {
      this.registroEnBloque = previo;
    }
  }

  async agregarTodosDelProveedor() {
    for (const c of [...this.pendientesDelProveedor]) {
      await this.agregarDelProveedor(c.serie);
    }
  }

  // ───────────── 1. Recojo en el proveedor ─────────────

  async buscarCilindro() {
    if (!this.proveedorSeleccionadoId) {
      this.mostrarToast('Primero seleccione el proveedor.', 'warning');
      return;
    }
    if (!this.hayCondicionEnvio) {
      this.mostrarToast('Marque al menos una condición del envío.', 'warning');
      return;
    }

    const serie = this.serieBusqueda.trim().toUpperCase();
    if (!serie) return;

    this.buscando = true;
    try {
      const { data, error } = await this.supabase
        .from('cilindros')
        .select('*, clientes(*)')
        .eq('numero_serie', serie)
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        this.cilindroActual = null;
        this.mostrarToast(`No se encontró el cilindro ${serie}.`, 'warning');
        return;
      }

      // En el recojo el cilindro debe estar FUERA de nuestros almacenes (en el proveedor).
      // Se toma en cuenta el último movimiento, las transferencias entre almacenes y,
      // si nunca tuvo movimientos, el almacén registrado en la ficha del cilindro.
      const ubic = await this.ubicacionEnNuestrosAlmacenes(data);
      if (ubic.dentro) {
        const nombreAlm =
          this.listaAlmacenes.find(a => Number(a.id) === Number(ubic.almacenId))?.nombre || 'un almacén';
        this.cilindroActual = null;
        this.mostrarToast(
          `El cilindro ${serie} figura dentro de ${nombreAlm} (propiedad de Electrametal); ` +
          `no está en el proveedor ${this.nombreProveedor || ''}.`.trim(),
          'warning'
        );
        return;
      }

      // Además debe estar en el proveedor ELEGIDO: su última salida tiene que haber sido hacia ese proveedor.
      const enProv = await this.validarEnProveedorElegido(data.numero_serie);
      if (!enProv.ok) {
        this.cilindroActual = null;
        this.mostrarToast(enProv.mensaje, 'warning');
        return;
      }

      const prop = await this.resolverPropietario(data);
      this.cilindroActual = {
        id: data.id,
        numero_serie: data.numero_serie,
        tipo_gas: data.tipo_gas || 'SIN TIPO DE GAS',
        propietario_tipo: prop.tipo,
        propietario_nombre: prop.nombre,
        propietario_doc: prop.doc
      };
      this.estadoRecogido = 'LLENO';
      this.motivoVacio = '';

      if (this.registroEnBloque) {
        await this.agregarAListaCarga();
        this.cilindroActual = null;
      }
    } catch (e) {
      console.error(e);
      this.mostrarToast('Error al buscar el cilindro.', 'danger');
    } finally {
      this.buscando = false;
      if (this.registroEnBloque) {
        // Deja el campo limpio y con el cursor listo para el siguiente escaneo
        this.serieBusqueda = '';
        setTimeout(() => this.inputSerie?.setFocus(), 150);
      }
    }
  }

  /**
   * Comprueba que el cilindro esté en el proveedor seleccionado, usando su ÚLTIMA salida
   * (salida_cilindros.cilindros_egresados guarda destino_tipo, destino_proveedor_id y destino_nombre).
   * Solo se llama cuando el cilindro ya está fuera de nuestros almacenes.
   */
  private async validarEnProveedorElegido(numeroSerie: string): Promise<{ ok: boolean; mensaje: string }> {
    try {
      const { data, error } = await this.supabase
        .from('salida_cilindros')
        .select('id, created_at, cilindros_egresados')
        .contains('cilindros_egresados', JSON.stringify([{ numero_serie: numeroSerie }]))
        .order('created_at', { ascending: false })
        .limit(1);
      if (error) throw error;

      if (!data || data.length === 0) {
        return {
          ok: false,
          mensaje: `El cilindro ${numeroSerie} no figura enviado a ningún proveedor; no se puede recoger de ${this.nombreProveedor || 'el proveedor'}.`
        };
      }

      const lista: any[] = Array.isArray(data[0].cilindros_egresados) ? data[0].cilindros_egresados : [];
      const item = lista.find(c => normalizarSerie(String(c?.numero_serie || '')) === normalizarSerie(numeroSerie));
      if (!item) return { ok: true, mensaje: '' };

      if (item.destino_tipo !== 'PROVEEDOR') {
        const donde = String(item.destino_nombre || item.destino || 'otro destino').toUpperCase();
        return {
          ok: false,
          mensaje: `El cilindro ${numeroSerie} salió por última vez hacia ${donde}, no hacia un proveedor.`
        };
      }

      const mismoProveedor = item.destino_proveedor_id !== undefined && item.destino_proveedor_id !== null
        ? String(item.destino_proveedor_id) === String(this.proveedorSeleccionadoId)
        : this.normalizarTexto(item.destino_nombre) === this.normalizarTexto(this.nombreProveedor);

      if (!mismoProveedor) {
        const otro = String(item.destino_nombre || 'otro proveedor').toUpperCase();
        return {
          ok: false,
          mensaje: `El cilindro ${numeroSerie} fue enviado a ${otro}, no a ${this.nombreProveedor || 'el proveedor seleccionado'}.`
        };
      }
      return { ok: true, mensaje: '' };
    } catch (e) {
      console.warn('No se pudo verificar el proveedor del cilindro:', e);   // si falla, no se bloquea
      return { ok: true, mensaje: '' };
    }
  }

  /**
   * Dice si el cilindro está dentro de alguno de nuestros almacenes.
   *  1) Último movimiento (ingreso/salida/recojo) vía cilindro-estado.
   *  2) Transferencia entre almacenes posterior a ese movimiento.
   *  3) Sin ningún movimiento: se usa cilindros.almacen_id.
   * Si no se puede consultar, no se bloquea (igual que antes).
   */
  private async ubicacionEnNuestrosAlmacenes(cil: any): Promise<{ dentro: boolean; almacenId: number | null }> {
    try {
      const estado: any = await obtenerEstado(this.supabase, normalizarSerie(cil.numero_serie));

      if (estado && estaDentro(estado)) {
        const transf = await this.almacenPorTransferencia(cil.numero_serie, estado);
        return { dentro: true, almacenId: transf ?? Number(estado.almacenId) };
      }

      // Fuera según su último movimiento: solo vale una transferencia más reciente que ese movimiento
      const transf = await this.almacenPorTransferencia(cil.numero_serie, estado, !!estado);
      if (transf) return { dentro: true, almacenId: transf };

      // Sin historial de movimientos: manda el almacén de la ficha del cilindro
      if (!estado && cil.almacen_id) {
        return { dentro: true, almacenId: Number(cil.almacen_id) };
      }
      return { dentro: false, almacenId: null };
    } catch (e) {
      console.warn('No se pudo verificar la ubicación del cilindro:', e);
      return { dentro: false, almacenId: null };
    }
  }

  /**
   * Determina de quién es el cilindro usando la tabla `cilindros`:
   * - cliente_id con valor  -> CLIENTE (nombre y RUC/DNI desde la tabla `clientes`),
   *                            o PROVEEDOR si ese RUC existe en la tabla `proveedores`
   * - cliente_id vacío      -> ELECTRAMETAL
   */
  private async resolverPropietario(d: any): Promise<{ tipo: string; nombre: string; doc: string }> {
    if (d.cliente_id === null || d.cliente_id === undefined) {
      return {
        tipo: 'ELECTRAMETAL',
        nombre: this.razonSocial.toUpperCase(),
        doc: `RUC: ${this.rucEmpresa}`
      };
    }

    let cli = Array.isArray(d.clientes) ? d.clientes[0] : d.clientes;

    // Si el join no trajo al cliente, se consulta directo
    if (!cli) {
      const { data, error } = await this.supabase
        .from('clientes').select('*').eq('id', d.cliente_id).maybeSingle();
      if (error) console.error('Error al leer clientes:', error);
      cli = data;
    }

    const nombre = String(
      cli?.nombre_razon_social || cli?.razon_social || cli?.nombre || ''
    ).trim().toUpperCase();

    const numDoc = String(cli?.num_documento || '').trim();
    const tipoDoc = String(
      cli?.tipo_documento || (numDoc.length === 11 ? 'RUC' : numDoc.length === 8 ? 'DNI' : 'DOC')
    ).trim().toUpperCase();
    const doc = numDoc ? `${tipoDoc}: ${numDoc}` : '';

    // Si el propietario es un proveedor (se guardó una copia en `clientes` al registrar el cilindro),
    // se muestra como PROVEEDOR y con el nombre vigente de la tabla `proveedores`.
    if (numDoc) {
      const delLista = this.listaProveedores.find(p => String(p.ruc || '').trim() === numDoc);
      let prov = delLista;
      if (!prov) {
        const { data } = await this.supabase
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

    return { tipo: 'CLIENTE', nombre, doc };
  }

  /** Color del badge según el tipo de gas (mismos colores que el listado de cilindros) */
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

  escanearQR() {
    this.mostrarToast('Abriendo escáner QR...');
  }

  async agregarAListaCarga() {
    if (!this.cilindroActual || this.guardando) return;

    if (this.estadoRecogido === 'VACIO' && !this.motivoVacio) {
      this.mostrarToast('Seleccione el motivo por el cual está vacío.', 'warning');
      return;
    }
    if (this.listaCilindrosCargados.some(c => c.numero_serie === this.cilindroActual.numero_serie)) {
      this.mostrarToast('Este cilindro ya está en la lista.', 'warning');
      return;
    }

    this.guardando = true;
    try {
      // Que el cilindro no esté ya en otro recojo sin terminar
      let consulta: any = this.supabase
        .from('recojo_proveedor_cilindros')
        .select('recojo_id, recojos_proveedor!inner(estado)')
        .eq('numero_serie', this.cilindroActual.numero_serie)
        .neq('recojos_proveedor.estado', 'COMPLETADO')
        .limit(1);
      if (this.recojoId) consulta = consulta.neq('recojo_id', this.recojoId);

      const { data: otros, error: errOtros } = await consulta;
      if (errOtros) throw errOtros;
      if (otros && otros.length > 0) {
        this.mostrarToast(
          `Este cilindro ya está en el recojo N° ${otros[0].recojo_id}, que aún no termina.`,
          'warning'
        );
        return;
      }

      const recojoId = await this.asegurarRecojo();

      const { data, error } = await this.supabase
        .from('recojo_proveedor_cilindros')
        .insert({
          recojo_id: recojoId,
          cilindro_id: this.cilindroActual.id,
          numero_serie: this.cilindroActual.numero_serie,
          tipo_gas: this.cilindroActual.tipo_gas,
          propietario_tipo: this.cilindroActual.propietario_tipo,
          propietario_nombre: this.cilindroActual.propietario_nombre,
          estado_recogido: this.estadoRecogido,
          motivo: this.estadoRecogido === 'VACIO' ? this.motivoVacio : null
        })
        .select('id')
        .single();

      if (error) throw error;

      this.listaCilindrosCargados.push({
        detalleId: data.id,
        id: this.cilindroActual.id,
        numero_serie: this.cilindroActual.numero_serie,
        tipo_gas: this.cilindroActual.tipo_gas,
        estado: this.estadoRecogido,
        motivo: this.estadoRecogido === 'VACIO' ? this.motivoVacio : undefined,
        propietario_tipo: this.cilindroActual.propietario_tipo,
        propietario_nombre: this.cilindroActual.propietario_nombre,
        verificado: false
      });

      this.cilindroActual = null;
      this.serieBusqueda = '';
      this.mostrarToast('Cilindro registrado.', 'success');
    } catch (e) {
      this.errorGuardado(e);
    } finally {
      this.guardando = false;
    }
  }

  async eliminarDeLista(index: number) {
    if (!this.puedeEditarCilindros) return;
    const item = this.listaCilindrosCargados[index];
    if (!item) return;

    try {
      if (item.detalleId) {
        const { error } = await this.supabase
          .from('recojo_proveedor_cilindros')
          .delete()
          .eq('id', item.detalleId);
        if (error) throw error;
      }
      this.listaCilindrosCargados.splice(index, 1);
    } catch (e) {
      this.errorGuardado(e);
    }
  }

  // ───────────── 2. Transporte ─────────────

  async confirmarCargaVehiculo() {
    try {
      await this.asegurarRecojo(); // guarda proveedor y condiciones vigentes
      await this.actualizarRecojo({
        estado: 'CARGADO',
        fecha_carga: new Date().toISOString()
      });
      this.estadoTransporte = 'CARGADO';
      this.fechasEtapas.carga = new Date();
      this.cilindroActual = null;
      await this.registrarEventoBitacora(
        `Cargados en movilidad ${this.listaCilindrosCargados.length} cilindros ` +
        `(${this.totalLlenos} llenos, ${this.totalVacios} vacíos) de ${this.nombreProveedor}. ` +
        `Condiciones del envío: ${this.textoCondiciones}.`
      );
      this.mostrarToast('Carga informada en el sistema.', 'success');
    } catch (e) {
      this.errorGuardado(e);
    }
  }

  /** Reabre la lista de cilindros para corregir un error (el recojo conserva su estado y su ruta). */
  async reabrirCarga() {
    const alerta = await this.alertCtrl.create({
      header: 'Editar recojo',
      message: 'Podrá cambiar el proveedor, las condiciones y los cilindros. Al terminar, presione "Listo".',
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Continuar', handler: () => { this.editandoCarga = true; } }
      ]
    });
    await alerta.present();
  }

  async terminarCorreccion() {
    if (this.listaCilindrosCargados.length === 0) {
      this.mostrarToast('El recojo debe tener al menos un cilindro.', 'warning');
      return;
    }
    try {
      await this.asegurarRecojo();   // guarda proveedor y condiciones editados
    } catch (e) {
      this.errorGuardado(e);
      return;
    }
    this.editandoCarga = false;
    this.cilindroActual = null;
    this.serieBusqueda = '';
    await this.registrarEventoBitacora(
      `Carga corregida: ahora ${this.listaCilindrosCargados.length} cilindros ` +
      `(${this.totalLlenos} llenos, ${this.totalVacios} vacíos).`
    );
    this.mostrarToast('Corrección guardada.', 'success');
  }

  // ───────────── Almacén de destino: avisar si los cilindros ya están ahí ─────────────

  /** Al elegir el almacén: si algún cilindro de la lista ya está en ese almacén, se avisa y no se acepta. */
  async cambiarAlmacenDestino(nuevo: string | number) {
    const previo = this.almacenDestinoId;
    this.almacenDestinoId = nuevo;
    if (!nuevo || String(nuevo) === String(previo)) return;

    const ya = await this.cilindrosYaEnAlmacen(Number(nuevo));
    if (ya.length > 0) {
      this.almacenDestinoId = previo;   // vuelve al almacén anterior (o a "Seleccione...")
      await this.avisarYaEnAlmacen(ya, Number(nuevo));
      return;
    }
    await this.guardarAlmacenDestino();
  }

  /** Series de la lista que, según su último movimiento, ya se encuentran dentro de ese almacén. */
  private async cilindrosYaEnAlmacen(almacenId: number): Promise<string[]> {
    if (!almacenId) return [];
    const resultados = await Promise.all(
      this.listaCilindrosCargados
        .filter(c => !!c.numero_serie)
        .map(async c => {
          try {
            const estado: any = await obtenerEstado(this.supabase, normalizarSerie(c.numero_serie));
            if (!estaDentro(estado)) return null;
            const transf = await this.almacenPorTransferencia(c.numero_serie, estado);
            const actual = transf ?? Number(estado.almacenId);
            return actual === almacenId ? c.numero_serie : null;
          } catch {
            return null;   // si no se pudo consultar, no se bloquea
          }
        })
    );
    return resultados.filter((s): s is string => !!s);
  }

  /** Si el cilindro fue transferido a otro almacén después de su último movimiento, manda ese almacén. */
  private async almacenPorTransferencia(numeroSerie: string, estado: any, exigirFecha = false): Promise<number | null> {
    try {
      const { data, error } = await this.supabase
        .from('transferencias_almacenes')
        .select('almacen_destino_id, created_at')
        .contains('cilindros_transferidos', JSON.stringify([{ numero_serie: numeroSerie }]))
        .order('created_at', { ascending: false })
        .limit(1);
      if (error || !data || data.length === 0) return null;

      const fechaTransf = new Date(data[0].created_at);
      if (isNaN(fechaTransf.getTime())) return null;

      const crudo = estado?.fecha ?? estado?.fechaMovimiento ?? estado?.fecha_movimiento ?? estado?.fechaSalida ?? estado?.created_at ?? null;
      // Si hay un movimiento previo pero no se conoce su fecha, no se puede comparar: no se asume nada
      if (exigirFecha && !crudo) return null;
      if (crudo) {
        const solo = String(crudo).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        const base = solo ? new Date(Number(solo[1]), Number(solo[2]) - 1, Number(solo[3])) : new Date(crudo);
        if (!isNaN(base.getTime()) && fechaTransf < base) return null;
      }
      return Number(data[0].almacen_destino_id);
    } catch {
      return null;
    }
  }

  private async avisarYaEnAlmacen(series: string[], almacenId: number) {
    const nombre = this.listaAlmacenes.find(a => Number(a.id) === almacenId)?.nombre || 'ese almacén';
    const lista = series.slice(0, 6).join(', ') + (series.length > 6 ? ` y ${series.length - 6} más` : '');
    const alerta = await this.alertCtrl.create({
      header: 'Ya están en ese almacén',
      message: series.length === 1
        ? `El cilindro ${lista} ya se encuentra en ${nombre}. Elija otro almacén de destino.`
        : `${series.length} cilindros ya se encuentran en ${nombre} (${lista}). Elija otro almacén de destino.`,
      buttons: ['Entendido']
    });
    await alerta.present();
  }

  /** Si se cambia el almacén durante el traslado, se guarda al instante. */
  async guardarAlmacenDestino() {
    if (!this.recojoId || !this.almacenDestinoId) return;
    if (!['CARGADO', 'EN_RUTA', 'DESPERFECTO'].includes(this.estadoTransporte)) return;
    try {
      await this.actualizarRecojo({ almacen_destino_id: Number(this.almacenDestinoId) });
      if (this.estadoTransporte !== 'CARGADO') {
        await this.registrarEventoBitacora(`Almacén de destino cambiado a: ${this.nombreAlmacen}.`);
      }
    } catch (e) {
      this.errorGuardado(e);
    }
  }

  async iniciarTraslado() {
    try {
      // Por si el almacén ya venía guardado: se vuelve a comprobar antes de salir
      const ya = await this.cilindrosYaEnAlmacen(Number(this.almacenDestinoId));
      if (ya.length > 0) {
        await this.avisarYaEnAlmacen(ya, Number(this.almacenDestinoId));
        return;
      }
      await this.actualizarRecojo({
        estado: 'EN_RUTA',
        almacen_destino_id: this.almacenDestinoId || null,
        fecha_inicio_traslado: new Date().toISOString()
      });
      this.estadoTransporte = 'EN_RUTA';
      this.fechasEtapas.traslado = new Date();
      await this.registrarEventoBitacora(
        `Vehículo en movimiento, en ruta hacia: ${this.nombreAlmacen || 'almacén destino'}.`
      );
      this.mostrarToast('Traslado iniciado. Estado: En Ruta.', 'primary');
    } catch (e) {
      this.errorGuardado(e);
    }
  }

  /** Toma la ubicación actual con el GPS del celular. Devuelve null si no se pudo. */
  private obtenerGPS(): Promise<{ lat: number; lng: number } | null> {
    return new Promise(resolve => {
      if (!('geolocation' in navigator)) {
        resolve(null);
        return;
      }
      navigator.geolocation.getCurrentPosition(
        pos => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
      );
    });
  }

  async registrarPuntoControl() {
    this.obteniendoUbicacion = true;
    const gps = await this.obtenerGPS();
    this.obteniendoUbicacion = false;

    const referencia = this.ubicacionActualTexto.trim();
    if (!gps && !referencia) {
      this.mostrarToast(
        'No se pudo obtener el GPS. Active la ubicación o escriba una referencia.',
        'warning'
      );
      return;
    }

    try {
      const mensaje = referencia
        ? `Ubicación: ${referencia}`
        : 'Ubicación registrada por GPS.';
      await this.registrarEventoBitacora(mensaje, false, gps?.lat, gps?.lng);
      this.ubicacionActualTexto = '';
      this.mostrarToast('Ubicación registrada.');
    } catch (e) {
      this.errorGuardado(e);
    }
  }

  async reportarDesperfecto() {
    // Primero se toma el GPS; si lo hay, el lugar escrito es opcional
    this.obteniendoUbicacion = true;
    const gps = await this.obtenerGPS();
    this.obteniendoUbicacion = false;

    const alert = await this.alertCtrl.create({
      header: 'Reportar Desperfecto',
      message: gps
        ? 'Se tomó su ubicación por GPS. Indique el detalle de la falla:'
        : 'No se pudo tomar el GPS. Indique el lugar y el detalle de la falla:',
      inputs: [
        {
          name: 'lugar',
          type: 'text',
          value: this.ubicacionActualTexto,
          placeholder: gps ? 'Referencia del lugar (opcional)' : 'Lugar. Ej. Km 45 Panamericana Norte'
        },
        { name: 'detalle', type: 'textarea', placeholder: 'Detalle de la falla' }
      ],
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        {
          text: 'Reportar',
          handler: (data: any) => {
            const lugar = (data.lugar || '').trim();
            const detalle = (data.detalle || '').trim();
            if (!detalle || (!gps && !lugar)) {
              this.mostrarToast(
                gps ? 'Indique el detalle de la falla.' : 'Indique el lugar y el detalle.',
                'warning'
              );
              return false;
            }
            this.guardarDesperfecto(lugar, detalle, gps);
            return true;
          }
        }
      ]
    });
    await alert.present();
  }

  private async guardarDesperfecto(
    lugar: string, detalle: string, gps: { lat: number; lng: number } | null
  ) {
    try {
      await this.actualizarRecojo({ estado: 'DESPERFECTO' });
      this.estadoTransporte = 'DESPERFECTO';
      await this.registrarEventoBitacora(
        `ALERTA DESPERFECTO${lugar ? ' en ' + lugar : ''}: ${detalle}`,
        true, gps?.lat, gps?.lng
      );
      this.ubicacionActualTexto = '';
      this.mostrarToast('Desperfecto reportado.', 'danger');
    } catch (e) {
      this.errorGuardado(e);
    }
  }

  async reanudarTraslado() {
    try {
      await this.actualizarRecojo({ estado: 'EN_RUTA' });
      this.estadoTransporte = 'EN_RUTA';
      await this.registrarEventoBitacora(
        `Desperfecto resuelto. Se reanuda el traslado hacia: ${this.nombreAlmacen || 'almacén destino'}.`
      );
      this.mostrarToast('Traslado reanudado.', 'primary');
    } catch (e) {
      this.errorGuardado(e);
    }
  }

  async confirmarLlegada() {
    try {
      await this.actualizarRecojo({
        estado: 'EN_VERIFICACION',
        fecha_llegada: new Date().toISOString()
      });
      this.estadoTransporte = 'EN_VERIFICACION';
      this.fechasEtapas.llegada = new Date();
      await this.registrarEventoBitacora(
        `La movilidad llegó a ${this.nombreAlmacen || 'almacén destino'}. Inicia verificación de cilindros.`
      );
      this.mostrarToast('Verifique cada cilindro.', 'primary');
    } catch (e) {
      this.errorGuardado(e);
    }
  }

  async verificarTodos() {
    const pendientes = this.listaCilindrosCargados.filter(c => !c.verificado);
    if (pendientes.length === 0 || !this.recojoId) return;

    try {
      const { error } = await this.supabase
        .from('recojo_proveedor_cilindros')
        .update({ verificado: true, fecha_verificacion: new Date().toISOString() })
        .eq('recojo_id', this.recojoId)
        .eq('verificado', false);
      if (error) throw error;
      pendientes.forEach(c => (c.verificado = true));
    } catch (e) {
      this.errorGuardado(e);
    }
  }

  /** Se llama al marcar o desmarcar el check de un cilindro; se guarda al instante. */
  async alternarVerificado(item: CilindroCarga, valor: boolean) {
    if (item.verificado === valor || !item.detalleId) return;
    const anterior = item.verificado;
    item.verificado = valor;

    const { error } = await this.supabase
      .from('recojo_proveedor_cilindros')
      .update({
        verificado: valor,
        fecha_verificacion: valor ? new Date().toISOString() : null
      })
      .eq('id', item.detalleId);

    if (error) {
      item.verificado = anterior;
      this.errorGuardado(error);
    }
  }

  async registrarIngresoAlmacen() {
    if (!this.todosVerificados) {
      this.mostrarToast('Verifique todos los cilindros primero.', 'warning');
      return;
    }

    const alert = await this.alertCtrl.create({
      header: 'Confirmar Ingreso a Almacén',
      message:
        `Se registrarán ${this.listaCilindrosCargados.length} cilindros ` +
        `(${this.totalLlenos} llenos, ${this.totalVacios} vacíos) en ${this.nombreAlmacen}.`,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        {
          text: 'Confirmar Ingreso',
          handler: () => {
            this.finalizarIngreso();
          }
        }
      ]
    });
    await alert.present();
  }

  private async finalizarIngreso() {
    try {
      const destino = Number(this.almacenDestinoId);
      if (!destino) {
        this.mostrarToast('No hay almacén de destino seleccionado.', 'warning');
        return;
      }

      const ids = this.listaCilindrosCargados.map(c => c.id).filter((id): id is number => !!id);

      // 1) INGRESO al almacén destino.
      //    La página Almacenes (y el resto de la app) calcula dónde está cada cilindro
      //    por su ÚLTIMO movimiento en ingreso_cilindros / salida_cilindros / recojos.
      //    ingreso_cilindros exige UNA propiedad y UN estado por registro, así que se
      //    crea un registro por cada combinación propiedad + cliente + estado.
      const clientePorCilindro = new Map<number, number | null>();
      if (ids.length > 0) {
        const { data: cils, error: errCils } = await this.supabase
          .from('cilindros').select('id, cliente_id').in('id', ids);
        if (errCils) throw errCils;
        (cils || []).forEach((c: any) => clientePorCilindro.set(c.id, c.cliente_id ?? null));
      }

      // Se respeta la forma en que ya están escritos estos valores en tus ingresos
      const propElectra = await this.valorExistente('propiedad', 'ELECTRAMETAL');
      const propCliente = await this.valorExistente('propiedad', 'CLIENTE');
      const estLleno = await this.valorExistente('estado', 'LLENO');
      const estVacio = await this.valorExistente('estado', 'VACIO');

      const grupos = new Map<string, { propiedad: string; clienteId: number | null; estado: string; lista: any[] }>();
      for (const c of this.listaCilindrosCargados) {
        const clienteId = c.id ? (clientePorCilindro.get(c.id) ?? null) : null;
        const propiedad = clienteId ? propCliente : propElectra;
        const estado = c.estado === 'LLENO' ? estLleno : estVacio;
        const clave = `${propiedad}|${clienteId ?? ''}|${estado}`;
        if (!grupos.has(clave)) grupos.set(clave, { propiedad, clienteId, estado, lista: [] });
        grupos.get(clave)!.lista.push({
          numero_serie: c.numero_serie,
          tipo_gas: c.tipo_gas,
          estado: c.estado,
          motivo: c.motivo ?? null
        });
      }

      const { data: auth } = await this.supabase.auth.getUser();
      const filas = Array.from(grupos.values()).map(g => ({
        almacen_id: destino,
        propiedad: g.propiedad,
        cliente_id: g.clienteId,
        estado: g.estado,
        observacion: `Recojo de proveedor N° ${this.recojoId}${this.nombreProveedor ? ' - ' + this.nombreProveedor : ''}`,
        cilindros_ingresados: g.lista,
        usuario_id: auth?.user?.id ?? null
      }));

      const { error: errIngreso } = await this.supabase.from('ingreso_cilindros').insert(filas);
      if (errIngreso) throw errIngreso;

      // 2) Dato auxiliar: también se actualiza cilindros.almacen_id (no bloquea si falla)
      if (ids.length > 0) {
        const { error: errCil } = await this.supabase
          .from('cilindros')
          .update({ almacen_id: destino })
          .in('id', ids);
        if (errCil) console.warn('No se pudo actualizar cilindros.almacen_id:', errCil);

        if (this.USAR_ESTADO_LLENADO) {
          for (const estado of ['LLENO', 'VACIO'] as const) {
            const idsEstado = this.listaCilindrosCargados
              .filter(c => c.estado === estado && c.id)
              .map(c => c.id as number);
            if (idsEstado.length === 0) continue;
            const { error } = await this.supabase
              .from('cilindros')
              .update({ estado_llenado: estado })
              .in('id', idsEstado);
            if (error) console.warn('No se pudo actualizar estado_llenado:', error);
          }
        }
      }

      // 3) Se cierra el recojo
      await this.actualizarRecojo({
        estado: 'COMPLETADO',
        almacen_destino_id: destino,
        fecha_ingreso: new Date().toISOString()
      });
      this.estadoTransporte = 'COMPLETADO';
      this.fechasEtapas.ingreso = new Date();
      await this.registrarEventoBitacora(
        `Ingreso registrado en ${this.nombreAlmacen}: ${this.totalLlenos} llenos y ${this.totalVacios} vacíos.`
      );
      this.mostrarToast(`¡Cilindros ingresados a ${this.nombreAlmacen}!`, 'success');
    } catch (e) {
      this.errorGuardado(e);
    }
  }

  private normalizarTexto(v: any): string {
    return String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
  }

  /** Devuelve el valor tal como ya está escrito en ingreso_cilindros (mayúsculas, tildes...). */
  private async valorExistente(columna: 'propiedad' | 'estado', deseado: string): Promise<string> {
    try {
      const { data } = await this.supabase
        .from('ingreso_cilindros')
        .select(columna)
        .order('created_at', { ascending: false })
        .limit(300);
      const hallado = (data || [])
        .map((f: any) => f[columna])
        .find((v: any) => this.normalizarTexto(v) === this.normalizarTexto(deseado));
      return hallado || deseado;
    } catch {
      return deseado;
    }
  }

  // ───────────── Navegación: lista, historial y recojo ─────────────

  private claveDia(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  /**
   * Número correlativo por día: el primer recojo creado cada día es el 1, el siguiente el 2, etc.
   * Devuelve un mapa id -> número. Si se elimina uno, los demás del día se renumeran.
   */
  private async numerarPorDia(fechas: Date[]): Promise<Map<number, number>> {
    const mapa = new Map<number, number>();
    if (fechas.length === 0) return mapa;
    try {
      const tiempos = fechas.map(f => f.getTime());
      const desde = new Date(Math.min(...tiempos));
      desde.setHours(0, 0, 0, 0);
      const hasta = new Date(Math.max(...tiempos));
      hasta.setHours(0, 0, 0, 0);
      hasta.setDate(hasta.getDate() + 1);

      const { data, error } = await this.supabase
        .from('recojos_proveedor')
        .select('id, created_at')
        .gte('created_at', desde.toISOString())
        .lt('created_at', hasta.toISOString())
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(5000);
      if (error) throw error;

      const contador = new Map<string, number>();
      for (const r of data || []) {
        const dia = this.claveDia(new Date(r.created_at));
        const n = (contador.get(dia) || 0) + 1;
        contador.set(dia, n);
        mapa.set(r.id, n);
      }
    } catch (e) {
      console.error('Error al numerar los recojos del día:', e);
    }
    return mapa;
  }

  /** Empieza un recojo en blanco (no se guarda nada hasta registrar el primer cilindro). */
  nuevoRecojo() {
    this.limpiarRecojo();
    this.vista = 'recojo';
  }

  /** Vuelve a la lista de recojos. Todo lo hecho ya está guardado. */
  async volverALista() {
    this.limpiarRecojo();
    this.vista = 'lista';
    await this.cargarRecojosEnCurso();
    if (this.tabLista === 'historial') await this.cargarHistorial();
  }

  private limpiarRecojo() {
    this.recojoId = null;
    this.proveedorSeleccionadoId = '';
    this.almacenDestinoId = '';
    this.condicionesEnvio = { llenado: true, ph: false, cambioValvula: false };
    this.serieBusqueda = '';
    this.cilindroActual = null;
    this.estadoRecogido = 'LLENO';
    this.motivoVacio = '';
    this.listaCilindrosCargados = [];
    this.estadoTransporte = 'PENDIENTE';
    this.editandoCarga = false;
    this.ubicacionActualTexto = '';
    this.bitacoraRuta = [];
    this.listaExpandida = false;
    this.fechasEtapas = {};
    this.cilindrosEnProveedor = [];
    this.panelProveedorAbierto = false;
  }

  async seleccionarTab(tab: 'curso' | 'historial') {
    this.tabLista = tab;
    if (tab === 'curso') await this.cargarRecojosEnCurso();
    else await this.cargarHistorial();
  }

  async cambiarFecha(valor: string) {
    this.fechaHistorial = valor || '';
    await this.cargarHistorial();
  }

  async irAHoy() {
    this.fechaHistorial = this.fechaHoyISO();
    await this.cargarHistorial();
  }

  async verTodosHistorial() {
    this.fechaHistorial = '';
    await this.cargarHistorial();
  }

  /** Recojos terminados; si hay una fecha elegida, solo los ingresados ese día. */
  async cargarHistorial() {
    this.cargandoHistorial = true;
    try {
      let consulta: any = this.supabase
        .from('recojos_proveedor')
        .select('id, created_at, proveedor_id, almacen_destino_id, fecha_ingreso')
        .eq('estado', 'COMPLETADO')
        .order('fecha_ingreso', { ascending: false })
        .limit(100);

      if (this.fechaHistorial) {
        const inicio = new Date(`${this.fechaHistorial}T00:00:00`);
        const fin = new Date(inicio);
        fin.setDate(fin.getDate() + 1);
        consulta = consulta
          .gte('fecha_ingreso', inicio.toISOString())
          .lt('fecha_ingreso', fin.toISOString());
      }

      const { data, error } = await consulta;
      if (error) throw error;

      const recojos: any[] = data || [];
      const conteo = new Map<number, { llenos: number; vacios: number }>();

      if (recojos.length > 0) {
        const { data: det, error: errDet } = await this.supabase
          .from('recojo_proveedor_cilindros')
          .select('recojo_id, estado_recogido')
          .in('recojo_id', recojos.map(r => r.id));
        if (errDet) throw errDet;

        for (const d of det || []) {
          const c = conteo.get(d.recojo_id) || { llenos: 0, vacios: 0 };
          if (d.estado_recogido === 'LLENO') c.llenos++;
          else c.vacios++;
          conteo.set(d.recojo_id, c);
        }
      }

      this.historial = recojos.map(r => {
        const c = conteo.get(r.id) || { llenos: 0, vacios: 0 };
        return {
          id: r.id,
          proveedor:
            this.listaProveedores.find(p => String(p.id) === String(r.proveedor_id))?.razon_social ||
            'Sin proveedor',
          almacen:
            this.listaAlmacenes.find(a => String(a.id) === String(r.almacen_destino_id))?.nombre || '',
          inicio: new Date(r.created_at),
          ingreso: r.fecha_ingreso ? new Date(r.fecha_ingreso) : null,
          llenos: c.llenos,
          vacios: c.vacios,
          total: c.llenos + c.vacios
        };
      });

      const nums = await this.numerarPorDia(this.historial.map(h => h.inicio));
      this.historial.forEach(h => (h.numero = nums.get(h.id) ?? h.id));
    } catch (e) {
      console.error('Error al leer el historial:', e);
      this.historial = [];
      this.mostrarToast('No se pudo cargar el historial.', 'danger');
    } finally {
      this.cargandoHistorial = false;
    }
  }

  // ───────────── Eliminar un recojo del historial ─────────────

  eliminandoId: number | null = null;
  generandoPdfId: number | null = null;

  /**
   * Primero pregunta "¿Estás seguro de eliminar?"; solo si se confirma se borra.
   * Al terminar un recojo se registró el ingreso al almacén (tabla `ingreso_cilindros`, observación
   * "Recojo de proveedor N° X"); ese ingreso también se borra para que no quede huérfano.
   */
  async eliminarRecojo(h: any, ev?: Event, numero?: number) {
    ev?.stopPropagation();
    if (!h?.id || this.eliminandoId) return;

    const alerta = await this.alertCtrl.create({
      header: '¿Estás seguro de eliminar?',
      subHeader: `Recojo N° ${numero ?? h.id} · ${h.proveedor}`,
      message: `Se borrará el recojo con sus ${h.total} cilindros, su bitácora y el ingreso que se registró ` +
        `en el almacén. Esta acción no se puede deshacer.`,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Sí, eliminar', role: 'confirm' }
      ]
    });
    await alerta.present();
    const { role } = await alerta.onDidDismiss();
    if (role !== 'confirm') return;

    await this.confirmarEliminarRecojo(h, numero);
  }

  private async confirmarEliminarRecojo(h: any, numero?: number) {
    const id: number = h.id;
    this.eliminandoId = id;

    // Se quita de la lista al instante; si algo falla, se vuelve a cargar el historial real
    this.historial = this.historial.filter(x => x.id !== id);

    try {
      const obs = `Recojo de proveedor N° ${id}`;

      // 1) Todo lo que depende del recojo, en paralelo (más rápido que uno por uno)
      const hijos = await Promise.all([
        this.supabase.from('ingreso_cilindros').delete().eq('observacion', obs),
        this.supabase.from('ingreso_cilindros').delete().like('observacion', `${obs} - %`),
        this.supabase.from('recojo_proveedor_cilindros').delete().eq('recojo_id', id),
        this.supabase.from('recojo_proveedor_bitacora').delete().eq('recojo_id', id)
      ]);
      for (const r of hijos) if (r.error) throw r.error;

      // 2) Después, el recojo
      const { data, error } = await this.supabase.from('recojos_proveedor').delete().eq('id', id).select('id');
      if (error) throw error;
      if (!data || data.length === 0) {
        throw new Error('No se pudo eliminar el recojo (revisa los permisos de la tabla en Supabase).');
      }

      this.mostrarToast(`Recojo N° ${numero ?? id} eliminado.`, 'success');
    } catch (e) {
      this.errorGuardado(e);
      await this.cargarHistorial();
    } finally {
      this.eliminandoId = null;
    }
  }

  // ───────────── Comprobante en PDF (blanco y negro) ─────────────

  /** Genera y descarga el comprobante del recojo terminado: solo negro sobre blanco, listo para imprimir. */
  async descargarComprobante(h: any, ev?: Event, numero?: number) {
    ev?.stopPropagation();
    if (!h?.id || this.generandoPdfId) return;
    this.generandoPdfId = h.id;

    try {
      const [cab, det, bit] = await Promise.all([
        this.supabase.from('recojos_proveedor').select('*').eq('id', h.id).single(),
        this.supabase.from('recojo_proveedor_cilindros').select('*').eq('recojo_id', h.id)
          .order('created_at', { ascending: true }),
        this.supabase.from('recojo_proveedor_bitacora').select('*').eq('recojo_id', h.id)
          .order('created_at', { ascending: true })
      ]);
      if (cab.error) throw cab.error;
      if (det.error) throw det.error;
      if (bit.error) throw bit.error;

      const r: any = cab.data;
      const cilindros: any[] = det.data || [];
      const desperfectos: any[] = (bit.data || []).filter((b: any) => !!b.es_desperfecto);

      const prov = this.listaProveedores.find(p => String(p.id) === String(r.proveedor_id));
      const alm = this.listaAlmacenes.find(a => String(a.id) === String(r.almacen_destino_id));
      const llenos = cilindros.filter(c => c.estado_recogido === 'LLENO').length;
      const vacios = cilindros.length - llenos;

      const fecha = (v: any): string => {
        if (!v) return '-';
        const d = new Date(v);
        if (isNaN(d.getTime())) return '-';
        const p = (n: number) => String(n).padStart(2, '0');
        return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
      };

      const { jsPDF } = await import('jspdf');
      const doc = new jsPDF({ unit: 'mm', format: 'a4' });
      const ANCHO = 210, MARGEN = 15, UTIL = ANCHO - MARGEN * 2;
      let y = 18;

      doc.setTextColor(0, 0, 0);
      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.3);

      const nuevaPaginaSiHaceFalta = (alto: number) => {
        if (y + alto > 280) { doc.addPage(); y = 18; }
      };

      // Encabezado
      doc.setFont('helvetica', 'bold'); doc.setFontSize(14);
      doc.text(this.razonSocial, MARGEN, y);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
      doc.text(`RUC: ${this.rucEmpresa}`, MARGEN, y + 5);

      doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
      doc.rect(ANCHO - MARGEN - 62, y - 6, 62, 16);
      doc.text('RECOJO DE PROVEEDOR', ANCHO - MARGEN - 31, y, { align: 'center' });
      doc.setFontSize(12);
      doc.text(`N° ${String(numero ?? r.id).padStart(6, '0')}`, ANCHO - MARGEN - 31, y + 6, { align: 'center' });
      y += 16;
      doc.line(MARGEN, y, ANCHO - MARGEN, y);
      y += 7;

      doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
      doc.text('COMPROBANTE DE RECOJO DE CILINDROS', ANCHO / 2, y, { align: 'center' });
      y += 8;

      // Datos generales (dos columnas)
      const dato = (etiqueta: string, valor: string, x: number, yy: number, ancho: number) => {
        doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5);
        doc.text(etiqueta, x, yy);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5);
        const lineas = doc.splitTextToSize(valor || '-', ancho);
        doc.text(lineas, x, yy + 4.5);
        return lineas.length;
      };
      const mitad = UTIL / 2;
      const provNombre = String(prov?.razon_social || h.proveedor || '-').toUpperCase();

      let n1 = dato('PROVEEDOR', provNombre, MARGEN, y, mitad - 4);
      let n2 = dato('RUC DEL PROVEEDOR', String(prov?.ruc || '-'), MARGEN + mitad, y, mitad);
      y += 5 + Math.max(n1, n2) * 4.5 + 2;

      n1 = dato('ALMACÉN DE INGRESO', String(alm?.nombre || h.almacen || '-').toUpperCase(), MARGEN, y, mitad - 4);
      n2 = dato('REGISTRADO POR', String(r.registrado_por_email || '-'), MARGEN + mitad, y, mitad);
      y += 5 + Math.max(n1, n2) * 4.5 + 2;

      const cond: string[] = [];
      if (r.cond_llenado) cond.push('Llenado');
      if (r.cond_ph) cond.push('Prueba hidrostática');
      if (r.cond_cambio_valvula) cond.push('Cambio de válvula');
      n1 = dato('CONDICIONES DEL ENVÍO', cond.join(', ') || '-', MARGEN, y, mitad - 4);
      n2 = dato('DURACIÓN', this.tiempoTranscurrido(new Date(r.created_at), r.fecha_ingreso ? new Date(r.fecha_ingreso) : null) || '-', MARGEN + mitad, y, mitad);
      y += 5 + Math.max(n1, n2) * 4.5 + 3;

      // Fechas
      doc.rect(MARGEN, y, UTIL, 15);
      const etapas: [string, any][] = [
        ['Inicio', r.created_at], ['Carga', r.fecha_carga], ['Traslado', r.fecha_inicio_traslado],
        ['Llegada', r.fecha_llegada], ['Ingreso', r.fecha_ingreso]
      ];
      const anchoEtapa = UTIL / etapas.length;
      etapas.forEach(([et, v], i) => {
        const x = MARGEN + anchoEtapa * i + 2;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
        doc.text(et.toUpperCase(), x, y + 5);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
        doc.text(fecha(v), x, y + 10.5);
      });
      y += 21;

      // Tabla de cilindros
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
      doc.text('DETALLE DE CILINDROS', MARGEN, y);
      y += 3;

      const cols = [
        { t: 'N°', w: 10 }, { t: 'N° DE SERIE', w: 32 }, { t: 'TIPO DE GAS', w: 36 },
        { t: 'ESTADO', w: 20 }, { t: 'MOTIVO', w: 30 }, { t: 'PROPIETARIO', w: 52 }
      ];
      const dibujarCabecera = () => {
        doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
        doc.rect(MARGEN, y, UTIL, 7);
        let x = MARGEN;
        cols.forEach(c => { doc.text(c.t, x + 1.5, y + 4.7); x += c.w; if (x < ANCHO - MARGEN - 1) doc.line(x, y, x, y + 7); });
        y += 7;
      };
      dibujarCabecera();

      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
      cilindros.forEach((c, i) => {
        const prop = [c.propietario_tipo, c.propietario_nombre].filter(Boolean).join(' - ') || '-';
        const celdas = [
          String(i + 1),
          String(c.numero_serie || '-'),
          String(c.tipo_gas || '-'),
          c.estado_recogido === 'LLENO' ? 'LLENO' : 'VACÍO',
          String(c.motivo || '-'),
          prop
        ];
        const lineas = celdas.map((t, k) => doc.splitTextToSize(t, cols[k].w - 3));
        const alto = Math.max(...lineas.map(l => l.length)) * 4 + 3;

        if (y + alto > 280) { doc.addPage(); y = 18; dibujarCabecera(); doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); }

        doc.rect(MARGEN, y, UTIL, alto);
        let x = MARGEN;
        lineas.forEach((l, k) => {
          doc.text(l, x + 1.5, y + 4.5);
          x += cols[k].w;
          if (k < cols.length - 1) doc.line(x, y, x, y + alto);
        });
        y += alto;
      });
      if (cilindros.length === 0) {
        doc.rect(MARGEN, y, UTIL, 8);
        doc.text('Sin cilindros registrados.', MARGEN + 2, y + 5.3);
        y += 8;
      }

      // Totales
      nuevaPaginaSiHaceFalta(22);
      y += 6;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
      doc.text(`TOTAL: ${cilindros.length}`, MARGEN, y);
      doc.text(`LLENOS: ${llenos}`, MARGEN + 45, y);
      doc.text(`VACÍOS: ${vacios}`, MARGEN + 90, y);
      y += 6;

      // Desperfectos durante el traslado (solo si hubo)
      if (desperfectos.length > 0) {
        nuevaPaginaSiHaceFalta(14);
        y += 3;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(9);
        doc.text('INCIDENCIAS DURANTE EL TRASLADO', MARGEN, y);
        y += 5;
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
        desperfectos.forEach(b => {
          const lineas = doc.splitTextToSize(`${fecha(b.created_at)} - ${b.mensaje || ''}`, UTIL);
          nuevaPaginaSiHaceFalta(lineas.length * 4 + 2);
          doc.text(lineas, MARGEN, y);
          y += lineas.length * 4 + 1;
        });
      }

      // Firmas
      nuevaPaginaSiHaceFalta(32);
      y += 22;
      doc.setLineWidth(0.3);
      doc.line(MARGEN + 5, y, MARGEN + 70, y);
      doc.line(ANCHO - MARGEN - 70, y, ANCHO - MARGEN - 5, y);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
      doc.text('ENTREGADO POR (PROVEEDOR)', MARGEN + 37.5, y + 4.5, { align: 'center' });
      doc.text('RECIBIDO POR (ELECTRAMETAL)', ANCHO - MARGEN - 37.5, y + 4.5, { align: 'center' });

      // Pie en todas las páginas
      const total = doc.getNumberOfPages();
      for (let p = 1; p <= total; p++) {
        doc.setPage(p);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
        doc.text(`Emitido el ${fecha(new Date())}`, MARGEN, 290);
        doc.text(`Página ${p} de ${total}`, ANCHO - MARGEN, 290, { align: 'right' });
      }

      // En vez de descargar de inmediato, se abre la vista previa (ver, descargar o compartir)
      const numTxt = String(numero ?? r.id).padStart(6, '0');
      this.reporte = {
        blob: doc.output('blob'),
        nombreArchivo: `Recojo_proveedor_${numTxt}.pdf`,
        numero: numTxt,
        proveedor: provNombre,
        ruc: String(prov?.ruc || '-'),
        almacen: String(alm?.nombre || h.almacen || '-').toUpperCase(),
        registradoPor: String(r.registrado_por_email || '-'),
        condiciones: cond.join(', ') || '-',
        duracion: this.tiempoTranscurrido(new Date(r.created_at), r.fecha_ingreso ? new Date(r.fecha_ingreso) : null) || '-',
        etapas: etapas.map(([et, v]) => ({ etiqueta: et, valor: fecha(v) })),
        cilindros: cilindros.map((c, i) => ({
          n: i + 1,
          serie: String(c.numero_serie || '-'),
          gas: String(c.tipo_gas || '-'),
          estado: c.estado_recogido === 'LLENO' ? 'LLENO' : 'VACÍO',
          motivo: String(c.motivo || '-'),
          propietario: [c.propietario_tipo, c.propietario_nombre].filter(Boolean).join(' - ') || '-'
        })),
        total: cilindros.length,
        llenos,
        vacios,
        incidencias: desperfectos.map(b => `${fecha(b.created_at)} - ${b.mensaje || ''}`)
      };
      this.reporteAbierto = true;
    } catch (e) {
      console.error(e);
      this.mostrarToast('No se pudo generar el comprobante.', 'danger');
    } finally {
      this.generandoPdfId = null;
    }
  }

  // ───────────── Vista previa del reporte: ver, descargar, compartir ─────────────

  reporteAbierto = false;
  reporte: any = null;

  cerrarReporte() {
    this.reporteAbierto = false;
  }

  /** Descarga el PDF (laptop: descarga directa; celular: menú de Android para guardarlo). */
  async descargarPdf() {
    if (!this.reporte) return;
    await this.archivos.exportarPdf(this.reporte.blob, this.reporte.nombreArchivo);
  }

  /**
   * Abre el menú de compartir (WhatsApp, Telegram, correo, etc.) con el PDF adjunto.
   * Si el dispositivo no lo permite (algunas laptops), se descarga el PDF.
   */
  async compartirPdf() {
    if (!this.reporte) return;
    const r = await this.archivos.compartirPdf(
      this.reporte.blob,
      this.reporte.nombreArchivo,
      `Comprobante de recojo N° ${this.reporte.numero} - ${this.reporte.proveedor}`
    );
    if (r === 'descargado') {
      this.mostrarToast(
        'Este dispositivo no permite compartir directo. Se descargó el PDF para enviarlo desde sus archivos.',
        'warning'
      );
    }
  }

  get hoyISO(): string {
    return this.fechaHoyISO();
  }

  private fechaHoyISO(): string {
    const d = new Date();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mm}-${dd}`;
  }

  /** Tiempo entre dos fechas en texto corto: "35 min", "2 h 15 min", "1 día 3 h". */
  tiempoTranscurrido(desde?: Date | null, hasta?: Date | null): string {
    if (!desde) return '';
    const fin = hasta || new Date();
    const min = Math.max(0, Math.floor((fin.getTime() - desde.getTime()) / 60000));
    if (min < 1) return 'menos de 1 min';
    if (min < 60) return `${min} min`;
    const horas = Math.floor(min / 60);
    if (horas < 24) {
      const m = min % 60;
      return m ? `${horas} h ${m} min` : `${horas} h`;
    }
    const dias = Math.floor(horas / 24);
    const h = horas % 24;
    return `${dias} ${dias === 1 ? 'día' : 'días'}${h ? ` ${h} h` : ''}`;
  }

  /** La lista de cilindros se despliega sola al registrar o verificar; después se puede abrir con un botón. */
  get mostrarLista(): boolean {
    return this.estadoTransporte === 'PENDIENTE' ||
      this.estadoTransporte === 'EN_VERIFICACION' ||
      this.editandoCarga ||
      this.listaExpandida;
  }
  get puedeColapsarLista(): boolean {
    return this.estadoTransporte !== 'PENDIENTE' && this.estadoTransporte !== 'EN_VERIFICACION';
  }

  /** Agrega un evento a la bitácora: se guarda en la base y se muestra en pantalla. */
  private async registrarEventoBitacora(
    mensaje: string,
    esDesperfecto = false,
    latitud?: number | null,
    longitud?: number | null
  ) {
    if (this.recojoId) {
      const { error } = await this.supabase
        .from('recojo_proveedor_bitacora')
        .insert({
          recojo_id: this.recojoId,
          mensaje,
          es_desperfecto: esDesperfecto,
          latitud: latitud ?? null,
          longitud: longitud ?? null
        });
      if (error) {
        console.error('Error al guardar la bitácora:', error);
        this.mostrarToast('El evento no se guardó en la bitácora.', 'warning');
      }
    }
    this.bitacoraRuta.unshift({
      hora: new Date(),
      mensaje,
      esDesperfecto,
      latitud: latitud ?? null,
      longitud: longitud ?? null
    });
  }

  obtenerEtiquetaTransporte(): string {
    return ETIQUETAS_ESTADO[this.estadoTransporte] || this.estadoTransporte;
  }

  private async mostrarToast(message: string, color: string = 'dark') {
    const toast = await this.toastCtrl.create({ message, duration: 2500, color, position: 'bottom' });
    await toast.present();
  }
}