import { Component, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  ToastController,
  IonHeader,
  IonToolbar,
  IonButtons,
  IonBackButton,
  IonTitle,
  IonContent,
  IonIcon,
  IonSpinner,
  IonModal,
  IonButton
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  swapHorizontalOutline,
  scanOutline,
  searchOutline,
  closeCircle,
  trashOutline,
  cubeOutline,
  checkmarkCircle,
  ellipseOutline,
  storefrontOutline,
  documentTextOutline,
  addCircleOutline,
  alertCircle,
  businessOutline,
  timeOutline,
  chevronDownOutline,
  eyeOutline,
  printOutline,
  logoWhatsapp,
  mailOutline,
  downloadOutline
} from 'ionicons/icons';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { MENSAJE_ESCANER_DESCARGANDO, prepararEscanerQR } from '../services/escaner-qr';
import { SupabaseService } from '../services/supabase';
import { cargarEstados, estaDentro, normalizarSerie } from '../services/cilindro-estado';

// ======================= Tipos =======================
interface CilindroLista {
  numero_serie: string;
  tipo_gas: string | null;
  marca: string | null;
  contenido: number | null;        // capacidad registrada del cilindro
  unidad_medida: string | null;    // M3 o KG
}

interface CilindroSeleccionado extends CilindroLista {
  almacenId: number | null;   // almacén donde está ahora
  almacenNombre: string;
}

interface DatosReporte {
  id: number | string | null;
  fecha: Date;
  destino: string;
  usuario: string | null;
  observaciones: string | null;
  cilindros: { numero_serie: string; tipo_gas: string | null; marca: string | null; origen: string }[];
  firmaEntrega?: string | null;   // firma en pantalla de quien entrega (imagen PNG)
  firmaRecibe?: string | null;    // firma en pantalla de quien recibe (imagen PNG)
}

interface HistorialItem {
  id: number;
  fecha: Date;
  destino: string;
  usuario: string | null;
  observaciones: string | null;
  cantidad: number;
  cilindros: { numero_serie: string; origen: string }[];
  firmaEntrega?: string | null;
  firmaRecibe?: string | null;
}

// Ruta del logo de la empresa (src/assets/icon/logo_ele.png)
const LOGO_PATH = 'assets/icon/logo_ele.png';

// Cuántos cilindros se muestran a la vez en la lista (se acota escribiendo la serie)
const LIMITE_LISTA = 40;

@Component({
  selector: 'app-transf-almacenes',
  templateUrl: './transf_almacenes.html',
  styleUrls: ['./transf_almacenes.scss'],
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonBackButton,
    IonTitle,
    IonContent,
    IonIcon,
    IonSpinner,
    IonModal,
    IonButton
  ]
})
export class TransfAlmacenesPage {
  almacenes: { id: number; nombre: string }[] = [];
  origenId: number | null = null;
  destinoId: number | null = null;

  // Cilindros que están ahora en el almacén de origen (con búsqueda por serie)
  cilindrosOrigen: CilindroSeleccionado[] = [];
  busqueda: string = '';
  resultados: CilindroSeleccionado[] = [];
  hayMas = false;
  buscando = false;
  private temporizador: any;

  // Cilindros elegidos para transferir
  seleccionados: CilindroSeleccionado[] = [];
  validando = new Set<string>();

  observaciones: string = '';
  guardando = false;
  generandoPdf = false;

  // Última transferencia registrada (para descargar su reporte)
  ultima: DatosReporte | null = null;

  // Historial de transferencias
  verHistorial = false;
  cargandoHistorial = false;
  historial: HistorialItem[] = [];
  expandidoId: number | null = null;
  pdfHistorialId: number | null = null;

  // Vista previa del PDF (botón "Ver")
  verPdfId: number | null = null;
  vistaPaginas: string[] | null = null;   // páginas del reporte como imágenes (se ven igual en el celular)
  vistaPdfItem: HistorialItem | null = null;

  // Firma digital en pantalla (igual que en Recojo): primero quien entrega y luego quien recibe
  modalFirmaAbierta = false;
  firmaPaso: 'entrega' | 'recibe' = 'entrega';
  hayFirma = false;
  private canvasFirma: HTMLCanvasElement | null = null;
  private dibujando = false;
  private resolverFirma: ((firma: string | null) => void) | null = null;

  constructor(
    private supabaseService: SupabaseService,
    private toastController: ToastController,
    private cdr: ChangeDetectorRef
  ) {
    addIcons({
      swapHorizontalOutline, scanOutline, searchOutline, closeCircle, trashOutline,
      cubeOutline, checkmarkCircle, ellipseOutline, storefrontOutline,
      documentTextOutline, addCircleOutline, alertCircle, businessOutline,
      timeOutline, chevronDownOutline, eyeOutline, printOutline, logoWhatsapp,
      mailOutline, downloadOutline
    });
  }

  async ionViewWillEnter() {
    this.ajustarTopeInferior();
    await this.cargarAlmacenes();
    await this.cargarCilindrosDelOrigen();
  }

  // Tope inferior: si el celular no informa la altura de su barra de navegación
  // (botones de Android), se reserva el espacio para que el contenido no pase por detrás.
  private ajustarTopeInferior() {
    const sonda = document.createElement('div');
    sonda.style.cssText =
      'position:fixed;left:0;bottom:0;width:1px;height:0;visibility:hidden;pointer-events:none;' +
      'padding-bottom:max(env(safe-area-inset-bottom,0px),var(--ion-safe-area-bottom,0px),var(--safe-area-inset-bottom,0px))';
    document.body.appendChild(sonda);
    const medido = parseFloat(getComputedStyle(sonda).paddingBottom) || 0;
    sonda.remove();
    const px = medido > 0 ? 0 : Capacitor.getPlatform() === 'android' ? 48 : 0;
    document.documentElement.style.setProperty('--tope-abajo', px + 'px');
  }

  // =====================================================
  //                     ALMACENES
  // =====================================================
  async cargarAlmacenes() {
    try {
      const { data, error } = await this.supabaseService.supabase
        .from('almacenes')
        .select('id, nombre')
        .order('nombre', { ascending: true });
      if (error) throw error;
      this.almacenes = data || [];
    } catch (err: any) {
      this.mostrarToast('No se pudieron cargar los almacenes: ' + (err.message || err), 'danger');
    } finally {
      this.cdr.detectChanges();
    }
  }

  nombreAlmacen(id: number | null): string {
    const a = this.almacenes.find(x => x.id === Number(id));
    return a ? a.nombre : '';
  }

  // Capacidad según el registro del cilindro: acetileno en kg; los demás en M3 o KG
  capacidad(c: { tipo_gas?: string | null; contenido?: number | null; unidad_medida?: string | null }): string {
    if (!c?.contenido) return '';
    const esAcetileno = String(c.tipo_gas || '').toUpperCase() === 'ACETILENO';
    const unidad = esAcetileno ? 'KG' : String(c.unidad_medida || '').toUpperCase();
    return `${c.contenido} ${unidad}`.trim();
  }

  // Clase de color según el tipo de gas (oxígeno verde, nitrógeno amarillo, acetileno rojo,
  // CO2 gris, argón marrón, mezcla marrón/gris)
  claseGas(tipoGas: string | null | undefined): string {
    const g = String(tipoGas || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    if (g.includes('MEZCLA')) return 'gas-mezcla';
    if (g.includes('OXIGENO')) return 'gas-oxigeno';
    if (g.includes('NITROGENO')) return 'gas-nitrogeno';
    if (g.includes('ACETILENO')) return 'gas-acetileno';
    if (g.includes('DIOXIDO') || g.includes('CO2')) return 'gas-co2';
    if (g.includes('ARGON')) return 'gas-argon';
    return '';
  }

  // =====================================================
  //            LISTA DE CILINDROS REGISTRADOS
  // =====================================================
  alEscribir() {
    clearTimeout(this.temporizador);
    this.temporizador = setTimeout(() => this.buscar(), 350);
  }

  limpiarBusqueda() {
    this.busqueda = '';
    this.buscar();
  }

  // Filtra, entre los cilindros del almacén de origen, por la serie escrita
  buscar() {
    const termino = normalizarSerie(this.busqueda || '');
    const coincidentes = this.cilindrosOrigen.filter(
      c => !termino || normalizarSerie(c.numero_serie).includes(termino)
    );
    this.hayMas = coincidentes.length > LIMITE_LISTA;
    this.resultados = coincidentes.slice(0, LIMITE_LISTA);
    this.cdr.detectChanges();
  }

  // =====================================================
  //                 ELEGIR CILINDROS
  // =====================================================
  estaElegido(serie: string): boolean {
    return this.indiceElegido(serie) >= 0;
  }

  private indiceElegido(serie: string): number {
    const clave = normalizarSerie(serie);
    return this.seleccionados.findIndex(c => normalizarSerie(c.numero_serie) === clave);
  }

  alternar(c: CilindroSeleccionado) {
    const i = this.indiceElegido(c.numero_serie);
    if (i >= 0) {
      this.seleccionados.splice(i, 1);
      return;
    }
    this.seleccionados.unshift({ ...c });
  }

  quitar(i: number) {
    this.seleccionados.splice(i, 1);
  }

  // Almacenes a los que se puede mandar: todos menos el de origen
  get almacenesDestino(): { id: number; nombre: string }[] {
    return this.almacenes.filter(a => !this.origenId || a.id !== Number(this.origenId));
  }

  // Al elegir otro almacén de origen se empieza de cero con sus cilindros
  async alCambiarOrigen(id: number | null) {
    this.origenId = id;
    this.seleccionados = [];
    this.busqueda = '';
    if (this.destinoId && Number(this.destinoId) === Number(id)) this.destinoId = null;
    await this.cargarCilindrosDelOrigen();
  }

  // Carga los cilindros que están ahora DENTRO de planta y en el almacén de origen elegido
  private async cargarCilindrosDelOrigen() {
    this.cilindrosOrigen = [];
    if (!this.origenId) {
      this.buscar();
      return;
    }

    const origenCargado = Number(this.origenId);
    this.buscando = true;
    this.cdr.detectChanges();

    try {
      const supabase = this.supabaseService.supabase;
      const [estados, transferencias, cilindros] = await Promise.all([
        cargarEstados(supabase),
        this.cargarUltimasTransferencias(),
        this.cargarTodosLosCilindros()
      ]);

      // Si mientras tanto se eligió otro almacén, esta respuesta ya no sirve
      if (Number(this.origenId) !== origenCargado) return;

      const lista: CilindroSeleccionado[] = [];
      for (const c of cilindros) {
        const clave = normalizarSerie(c.numero_serie);
        const estado: any = estados.get(clave);
        if (!estado || !estaDentro(estado)) continue;

        const almacenId = this.ubicacionActual(clave, estado, transferencias);
        if (almacenId === origenCargado) {
          lista.push({ ...c, almacenId, almacenNombre: this.nombreAlmacen(almacenId) || 'SIN ALMACÉN' });
        }
      }
      this.cilindrosOrigen = lista;
    } catch (err: any) {
      this.mostrarToast('No se pudieron cargar los cilindros del almacén: ' + (err.message || err), 'danger');
    } finally {
      if (Number(this.origenId) === origenCargado) {
        this.buscando = false;
        this.buscar();
      }
    }
  }

  // Todos los cilindros registrados (se piden por páginas porque Supabase entrega hasta 1000 por consulta)
  private async cargarTodosLosCilindros(): Promise<CilindroLista[]> {
    const todos: CilindroLista[] = [];
    const paso = 1000;
    for (let desde = 0; ; desde += paso) {
      const { data, error } = await this.supabaseService.supabase
        .from('cilindros')
        .select('numero_serie, tipo_gas, marca, contenido, unidad_medida')
        .order('numero_serie', { ascending: true })
        .range(desde, desde + paso - 1);
      if (error) throw error;
      todos.push(...(data || []));
      if (!data || data.length < paso) break;
    }
    return todos;
  }

  // Última transferencia de cada cilindro: a qué almacén fue y cuándo
  private async cargarUltimasTransferencias(): Promise<Map<string, { almacenId: number; fecha: Date }>> {
    const mapa = new Map<string, { almacenId: number; fecha: Date }>();
    try {
      const { data, error } = await this.supabaseService.supabase
        .from('transferencias_almacenes')
        .select('almacen_destino_id, cilindros_transferidos, created_at')
        .order('created_at', { ascending: false })
        .limit(1000);
      if (error || !data) return mapa;

      data.forEach((fila: any) => {
        let lista: any = fila.cilindros_transferidos;
        if (typeof lista === 'string') {
          try { lista = JSON.parse(lista); } catch { lista = []; }
        }
        if (!Array.isArray(lista)) return;
        lista.forEach((c: any) => {
          const clave = normalizarSerie(c?.numero_serie);
          // Vienen de la más reciente a la más antigua: la primera que aparece es la última
          if (clave && !mapa.has(clave)) {
            mapa.set(clave, { almacenId: Number(fila.almacen_destino_id), fecha: new Date(fila.created_at) });
          }
        });
      });
    } catch {
      // sin transferencias previas: se usa el almacén del último ingreso
    }
    return mapa;
  }

  // Almacén donde está ahora el cilindro: el de su última transferencia, si es posterior a su último ingreso
  private ubicacionActual(
    clave: string,
    estado: any,
    transferencias: Map<string, { almacenId: number; fecha: Date }>
  ): number | null {
    const transf = transferencias.get(clave);
    if (transf) {
      const crudo = estado?.fecha ?? estado?.fechaMovimiento ?? estado?.fecha_movimiento ??
        estado?.fechaSalida ?? estado?.created_at ?? null;
      let volvioAIngresar = false;
      if (crudo) {
        const solo = String(crudo).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        const base = solo ? new Date(Number(solo[1]), Number(solo[2]) - 1, Number(solo[3])) : new Date(crudo);
        volvioAIngresar = !isNaN(base.getTime()) && transf.fecha < base;
      }
      if (!volvioAIngresar) return transf.almacenId;
    }
    return estado?.almacenId ? Number(estado.almacenId) : null;
  }

  // Cilindros que ya están en el almacén de destino elegido (no se pueden transferir ahí)
  get yaEnDestino(): CilindroSeleccionado[] {
    if (!this.destinoId) return [];
    return this.seleccionados.filter(c => c.almacenId === Number(this.destinoId));
  }

  // =====================================================
  //            ESCÁNER (continuo: varios seguidos)
  // =====================================================
  async abrirEscaner() {
    if (!this.origenId) {
      this.mostrarToast('Elige primero el almacén de origen.', 'warning');
      return;
    }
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

      let agregados = 0;
      while (true) {
        const { barcodes } = await BarcodeScanner.scan();
        const codigo = barcodes.length > 0 ? (barcodes[0].rawValue || '').trim() : '';
        if (!codigo) break; // cámara cerrada: se termina

        const cil = this.cilindrosOrigen.find(c => normalizarSerie(c.numero_serie) === normalizarSerie(codigo));
        if (!cil) {
          this.mostrarToast(`El cilindro "${codigo}" no está en ${this.nombreAlmacen(this.origenId)}.`, 'warning');
          continue;
        }
        if (this.estaElegido(cil.numero_serie)) {
          this.mostrarToast(`El cilindro ${cil.numero_serie} ya está elegido.`, 'warning');
          continue;
        }
        this.seleccionados.unshift({ ...cil });
        agregados++;
        this.cdr.detectChanges();
      }
      if (agregados > 0) this.mostrarToast(`${agregados} cilindro(s) agregado(s).`, 'success');
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      if (!/cancel/i.test(msg)) this.mostrarToast('Error al escanear: ' + msg, 'danger');
    } finally {
      this.cdr.detectChanges();
    }
  }

  // =====================================================
  //                    CONFIRMAR
  // =====================================================
  get puedeConfirmar(): boolean {
    return !!this.origenId && !!this.destinoId && this.seleccionados.length > 0 &&
      this.yaEnDestino.length === 0 && !this.guardando;
  }

  async confirmar() {
    if (!this.puedeConfirmar) return;

    // Igual que en Recojo: antes de registrar se pide la firma en pantalla (entrega y recibe).
    // Si se cancela alguna, no se registra nada.
    const firmaEntrega = await this.pedirFirma('entrega');
    if (!firmaEntrega) {
      this.mostrarToast('Sin la firma de quien entrega no se registra la transferencia.', 'warning');
      return;
    }
    await new Promise(r => setTimeout(r, 450));   // deja cerrar el primer cuadro de firma
    const firmaRecibe = await this.pedirFirma('recibe');
    if (!firmaRecibe) {
      this.mostrarToast('Sin la firma de quien recibe no se registra la transferencia.', 'warning');
      return;
    }

    this.guardando = true;
    this.cdr.detectChanges();

    const { nombre, email } = await this.usuarioActual();
    const quien = nombre || email;
    const lista = [...this.seleccionados];

    try {
      const sb = this.supabaseService.supabase;
      const fila: any = {
        almacen_destino_id: Number(this.destinoId),
        cilindros_transferidos: lista.map(c => ({
          numero_serie: c.numero_serie,
          almacen_origen_id: c.almacenId,
          registrado_por: quien
        })),
        cantidad: lista.length,
        observaciones: this.observaciones.trim() || null,
        usuario_email: email,
        firma_entrega: firmaEntrega,
        firma_recibe: firmaRecibe
      };
      let res: any = await sb.from('transferencias_almacenes').insert(fila).select('id, created_at').single();
      if (res.error && /firma/i.test(res.error.message || '')) {
        // Faltan las columnas de firma: la transferencia se guarda igual (la firma sale solo en este reporte)
        const { firma_entrega, firma_recibe, ...sinFirma } = fila;
        res = await sb.from('transferencias_almacenes').insert(sinFirma).select('id, created_at').single();
        if (!res.error) {
          this.mostrarToast('Transferencia guardada, pero faltan las columnas firma_entrega y firma_recibe en transferencias_almacenes.', 'warning');
        }
      }
      const { data, error } = res;
      if (error) throw error;

      this.ultima = {
        id: data?.id ?? null,
        fecha: data?.created_at ? new Date(data.created_at) : new Date(),
        destino: this.nombreAlmacen(this.destinoId),
        usuario: quien,
        observaciones: this.observaciones.trim() || null,
        firmaEntrega,
        firmaRecibe,
        cilindros: lista.map(c => ({
          numero_serie: c.numero_serie,
          tipo_gas: c.tipo_gas,
          marca: c.marca,
          origen: c.almacenNombre
        }))
      };

      this.mostrarToast(`${lista.length} cilindro(s) enviado(s) a ${this.ultima.destino}.`, 'success');
      this.seleccionados = [];
      this.observaciones = '';
      this.destinoId = null;
      this.origenId = null;
      this.cilindrosOrigen = [];
      this.busqueda = '';
      this.buscar();
    } catch (err: any) {
      this.mostrarToast('No se pudo registrar la transferencia: ' + (err.message || err), 'danger');
    } finally {
      this.guardando = false;
      this.cdr.detectChanges();
    }
  }

  nuevaTransferencia() {
    this.ultima = null;
  }

  // Nombre (del Perfil) y correo del usuario con la sesión abierta
  private async usuarioActual(): Promise<{ nombre: string | null; email: string | null }> {
    let email = localStorage.getItem('emailUsuario') || null;
    let nombre = localStorage.getItem('nombreUsuario') || null;
    try {
      const { data } = await this.supabaseService.supabase.auth.getUser();
      const u: any = data?.user;
      if (u) {
        email = u.email || email;
        nombre = u.user_metadata?.nombre || nombre;
      }
    } catch { /* se usa lo guardado en el dispositivo */ }
    return { nombre, email };
  }

  // =====================================================
  //            HISTORIAL DE TRANSFERENCIAS
  // =====================================================
  async abrirHistorial() {
    this.verHistorial = true;
    this.cdr.detectChanges();
    await this.cargarHistorial();
  }

  cerrarHistorial() {
    this.verHistorial = false;
    this.cdr.detectChanges();
  }

  async cargarHistorial() {
    this.cargandoHistorial = true;
    this.cdr.detectChanges();
    try {
      if (this.almacenes.length === 0) await this.cargarAlmacenes();
      const actual = await this.usuarioActual();

      const { data, error } = await this.supabaseService.supabase
        .from('transferencias_almacenes')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) throw error;

      this.historial = (data || []).map((f: any) => {
        let lista: any = f.cilindros_transferidos;
        if (typeof lista === 'string') {
          try { lista = JSON.parse(lista); } catch { lista = []; }
        }
        if (!Array.isArray(lista)) lista = [];
        return {
          id: f.id,
          fecha: new Date(f.created_at),
          destino: this.nombreAlmacen(f.almacen_destino_id) || '-',
          // Nombre guardado con la transferencia; si es antigua, el nombre del usuario actual
          // (si el correo coincide) o, en último caso, el correo
          usuario: lista[0]?.registrado_por
            || (actual.nombre && f.usuario_email && f.usuario_email === actual.email ? actual.nombre : null)
            || f.usuario_email || null,
          observaciones: f.observaciones || null,
          cantidad: f.cantidad ?? lista.length,
          firmaEntrega: f.firma_entrega || null,
          firmaRecibe: f.firma_recibe || null,
          cilindros: lista.map((c: any) => ({
            numero_serie: String(c?.numero_serie ?? ''),
            origen: this.nombreAlmacen(c?.almacen_origen_id) || '-'
          }))
        } as HistorialItem;
      });
    } catch (err: any) {
      this.mostrarToast('No se pudo cargar el historial: ' + (err.message || err), 'danger');
    } finally {
      this.cargandoHistorial = false;
      this.cdr.detectChanges();
    }
  }

  alternarDetalle(h: HistorialItem) {
    this.expandidoId = this.expandidoId === h.id ? null : h.id;
  }

  origenesDe(h: HistorialItem): string {
    const o = Array.from(new Set(h.cilindros.map(c => c.origen).filter(x => x && x !== '-')));
    return o.length === 0 ? '-' : o.length === 1 ? o[0] : `${o.length} almacenes`;
  }

  // Arma los datos del reporte de una transferencia del historial (con tipo de gas y marca)
  private async datosDeHistorial(h: HistorialItem): Promise<DatosReporte> {
    const detalles = new Map<string, { tipo_gas: string | null; marca: string | null }>();
    const series = h.cilindros.map(c => c.numero_serie).filter(s => s);
    for (let i = 0; i < series.length; i += 150) {
      const { data } = await this.supabaseService.supabase
        .from('cilindros')
        .select('numero_serie, tipo_gas, marca')
        .in('numero_serie', series.slice(i, i + 150));
      (data || []).forEach((c: any) =>
        detalles.set(normalizarSerie(c.numero_serie), { tipo_gas: c.tipo_gas, marca: c.marca }));
    }

    return {
      id: h.id,
      fecha: h.fecha,
      destino: h.destino,
      usuario: h.usuario,
      observaciones: h.observaciones,
      firmaEntrega: h.firmaEntrega,
      firmaRecibe: h.firmaRecibe,
      cilindros: h.cilindros.map(c => {
        const d = detalles.get(normalizarSerie(c.numero_serie));
        return { numero_serie: c.numero_serie, tipo_gas: d?.tipo_gas ?? null, marca: d?.marca ?? null, origen: c.origen };
      })
    };
  }

  async descargarDeHistorial(h: HistorialItem) {
    if (this.pdfHistorialId !== null || this.verPdfId !== null) return;
    this.pdfHistorialId = h.id;
    this.cdr.detectChanges();
    try {
      const doc = await this.generarPdf(await this.datosDeHistorial(h));
      await this.guardarPdf(doc, `Transferencia_${String(h.id).padStart(6, '0')}.pdf`);
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      if (!/cancel/i.test(msg)) this.mostrarToast('No se pudo generar el reporte: ' + msg, 'danger');
    } finally {
      this.pdfHistorialId = null;
      this.cdr.detectChanges();
    }
  }

  // =====================================================
  //        OPCIONES DE LA TRANSFERENCIA REGISTRADA
  // =====================================================
  get numeroUltima(): string {
    return this.ultima && this.ultima.id !== null ? String(this.ultima.id).padStart(6, '0') : '-';
  }

  /** Vista previa del reporte recién registrado (con las firmas). */
  async verReporteUltima() {
    if (!this.ultima || this.generandoPdf) return;
    this.generandoPdf = true;
    this.cdr.detectChanges();
    try {
      const doc = await this.generarPdf(this.ultima);
      const paginas = await this.pdfAImagenes(doc.output('arraybuffer'));
      this.liberarVista();
      this.vistaPaginas = paginas;
    } catch (err: any) {
      this.mostrarToast('No se pudo generar el reporte: ' + (err?.message || err), 'danger');
    } finally {
      this.generandoPdf = false;
      this.cdr.detectChanges();
    }
  }

  /** Botón "Descargar" de la vista previa: sirve para el historial y para la transferencia recién hecha. */
  async descargarVista() {
    if (this.vistaPdfItem) await this.descargarDeHistorial(this.vistaPdfItem);
    else await this.descargarReporte();
  }

  async imprimirReporte() {
    if (!this.ultima || this.generandoPdf) return;
    this.generandoPdf = true;
    this.cdr.detectChanges();
    try {
      const doc = await this.generarPdf(this.ultima);
      if (Capacitor.isNativePlatform()) {
        // En el celular el menú de compartir incluye "Imprimir"
        await this.guardarPdf(doc, `Transferencia_${this.numeroUltima}.pdf`);
      } else {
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
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      if (!/cancel/i.test(msg)) this.mostrarToast('No se pudo imprimir el reporte: ' + msg, 'danger');
    } finally {
      this.generandoPdf = false;
      this.cdr.detectChanges();
    }
  }

  /** Resumen de la transferencia para enviarlo por WhatsApp o correo. */
  private textoResumen(): string {
    const u = this.ultima;
    if (!u) return '';
    const fecha = u.fecha.toLocaleString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
    const origenes = Array.from(new Set(u.cilindros.map(c => c.origen).filter(x => !!x)));
    const lineas = [
      `TRANSFERENCIA ENTRE ALMACENES N.º ${this.numeroUltima}`,
      'ELECTRAMETAL NORPERÚ S.A.C.',
      `Fecha: ${fecha}`,
      `Origen: ${origenes.join(', ') || '-'}  →  Destino: ${u.destino}`,
      `Cilindros (${u.cilindros.length}):`,
      ...u.cilindros.map((c, i) => `${i + 1}. ${c.numero_serie} · ${c.tipo_gas || 'NO ESPECIFICADO'}`),
      `Registrado por: ${u.usuario || '-'}`
    ];
    if (u.observaciones) lineas.push(`Observaciones: ${u.observaciones}`);
    lineas.push(`Firmas: entrega ${u.firmaEntrega ? 'sí' : 'no'} · recibe ${u.firmaRecibe ? 'sí' : 'no'}`);
    return lineas.join('\n');
  }

  enviarWhatsapp() {
    if (!this.ultima) return;
    window.open('https://wa.me/?text=' + encodeURIComponent(this.textoResumen()), '_blank');
  }

  enviarCorreo() {
    if (!this.ultima) return;
    const asunto = `Transferencia entre almacenes N.º ${this.numeroUltima} - ELECTRAMETAL`;
    window.location.href = `mailto:?subject=${encodeURIComponent(asunto)}&body=${encodeURIComponent(this.textoResumen())}`;
  }

  // =====================================================
  //            FIRMA DIGITAL EN PANTALLA
  // =====================================================

  /** Datos de la transferencia que se muestran en el cuadro de firma. */
  get resumenFirma(): { origen: string; destino: string; series: string; cantidad: number } {
    const origenes = Array.from(new Set(this.seleccionados.map(c => c.almacenNombre).filter(x => !!x)));
    return {
      origen: origenes.join(', ') || '-',
      destino: this.nombreAlmacen(this.destinoId) || '-',
      series: this.seleccionados.map(c => c.numero_serie).join(', '),
      cantidad: this.seleccionados.length
    };
  }

  pedirFirma(paso: 'entrega' | 'recibe'): Promise<string | null> {
    this.firmaPaso = paso;
    this.hayFirma = false;
    return new Promise(resolve => {
      this.resolverFirma = resolve;
      this.modalFirmaAbierta = true;
      this.cdr.detectChanges();
    });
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

  private cerrarModalFirma(firma: string | null) {
    const resolver = this.resolverFirma;
    this.resolverFirma = null;
    this.modalFirmaAbierta = false;
    this.dibujando = false;
    this.cdr.detectChanges();
    resolver?.(firma);
  }

  alCerrarseModalFirma() {
    if (this.resolverFirma) this.cerrarModalFirma(null);
    this.modalFirmaAbierta = false;
  }

  // Muestra en pantalla cómo se ve el PDF de esa transferencia
  async verReporteDeHistorial(h: HistorialItem) {
    if (this.pdfHistorialId !== null || this.verPdfId !== null) return;
    this.verPdfId = h.id;
    this.cdr.detectChanges();
    try {
      const doc = await this.generarPdf(await this.datosDeHistorial(h));
      const paginas = await this.pdfAImagenes(doc.output('arraybuffer'));
      this.liberarVista();
      this.vistaPaginas = paginas;
      this.vistaPdfItem = h;
    } catch (err: any) {
      this.mostrarToast('No se pudo generar el reporte: ' + (err?.message || err), 'danger');
    } finally {
      this.verPdfId = null;
      this.cdr.detectChanges();
    }
  }

  cerrarVistaPdf() {
    this.liberarVista();
    this.cdr.detectChanges();
  }

  private liberarVista() {
    this.vistaPaginas = null;
    this.vistaPdfItem = null;
  }

  // Convierte cada página del PDF en una imagen (el WebView del celular no trae visor de PDF)
  private async pdfAImagenes(datos: ArrayBuffer): Promise<string[]> {
    // @ts-ignore
    const pdfjs: any = await import('pdfjs-dist/build/pdf');
    // @ts-ignore
    await import('pdfjs-dist/build/pdf.worker.entry');

    const pdf = await pdfjs.getDocument({ data: new Uint8Array(datos) }).promise;
    const paginas: string[] = [];
    // Resolución alta para que el texto se vea nítido (mínimo 1600 px de ancho, también en computadora)
    const pxPantalla = Math.min(Math.max(window.innerWidth * Math.min(window.devicePixelRatio || 1, 3) * 1.5, 1600), 2400);

    for (let n = 1; n <= pdf.numPages; n++) {
      const pagina = await pdf.getPage(n);
      const base = pagina.getViewport({ scale: 1 });
      const viewport = pagina.getViewport({ scale: pxPantalla / base.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await pagina.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
      paginas.push(canvas.toDataURL('image/jpeg', 0.95));
    }
    return paginas;
  }

  // =====================================================
  //                   REPORTE PDF
  // =====================================================
  async descargarReporte() {
    if (!this.ultima || this.generandoPdf) return;
    this.generandoPdf = true;
    this.cdr.detectChanges();
    try {
      const doc = await this.generarPdf(this.ultima);
      const num = this.ultima.id !== null ? String(this.ultima.id).padStart(6, '0') : 'nueva';
      const nombre = `Transferencia_${num}.pdf`;

      await this.guardarPdf(doc, nombre);
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      if (!/cancel/i.test(msg)) this.mostrarToast('No se pudo generar el reporte: ' + msg, 'danger');
    } finally {
      this.generandoPdf = false;
      this.cdr.detectChanges();
    }
  }

  // En la computadora descarga directo; en el celular lo guarda y abre el menú para guardarlo/abrirlo/compartirlo
  private async guardarPdf(doc: any, nombre: string) {
    if (!Capacitor.isNativePlatform()) {
      doc.save(nombre);
      return;
    }
    const base64 = String(doc.output('datauristring')).split(',')[1];
    const archivo = await Filesystem.writeFile({ path: nombre, data: base64, directory: Directory.Cache });
    await Share.share({ title: nombre, url: archivo.uri, dialogTitle: 'Guardar reporte' });
  }

  private async cargarLogo(): Promise<{ data: string; w: number; h: number } | null> {
    try {
      const resp = await fetch(LOGO_PATH);
      if (!resp.ok) return null;
      const blob = await resp.blob();
      if (!blob.type.startsWith('image/')) return null;

      const data: string = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(r.result as string);
        r.onerror = () => rej();
        r.readAsDataURL(blob);
      });
      const dim: { w: number; h: number } = await new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => res({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => rej();
        img.src = data;
      });
      return { data, ...dim };
    } catch {
      return null;
    }
  }

  private async generarPdf(datos: DatosReporte): Promise<any> {
    // Se carga bajo demanda para no hacer pesada la app al abrir
    const { jsPDF } = await import('jspdf');

    type RGB = [number, number, number];
    const VERDE: RGB = [23, 124, 77];
    const GRIS: RGB = [100, 116, 139];
    const OSCURO: RGB = [30, 41, 59];
    const LINEA: RGB = [226, 232, 240];
    const FONDO_TABLA: RGB = [241, 245, 249];

    const fmtFecha = (d: Date) =>
      d.toLocaleDateString('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric' });
    const fmtHora = (d: Date) =>
      d.toLocaleTimeString('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', hour12: true });

    const doc: any = new jsPDF({ unit: 'mm', format: 'a4' });
    const ancho = doc.internal.pageSize.getWidth();
    const alto = doc.internal.pageSize.getHeight();
    const margen = 14;
    const contenidoW = ancho - margen * 2;
    const numero = datos.id !== null ? String(datos.id).padStart(6, '0') : '-';

    // ---------- Cabecera (fondo blanco para que resalte el logo) ----------
    const logo = await this.cargarLogo();
    let xTexto = margen;
    if (logo) {
      const maxH = 22, maxW = 50;
      const esc = Math.min(maxW / logo.w, maxH / logo.h);
      const w = logo.w * esc, h = logo.h * esc;
      doc.addImage(logo.data, 'PNG', margen, 8 + (22 - h) / 2, w, h);
      xTexto = margen + w + 8;
    }
    doc.setTextColor(...OSCURO);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text('ELECTRAMETAL', xTexto, 17.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(...GRIS);
    doc.text('NORPERÚ S.A.C.', xTexto, 23.5);

    // Número de transferencia
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(...GRIS);
    doc.text('TRANSFERENCIA N.º', ancho - margen, 15, { align: 'right' });
    doc.setFontSize(16);
    doc.setTextColor(...OSCURO);
    doc.text(numero, ancho - margen, 23, { align: 'right' });

    // Única línea de color
    doc.setFillColor(...VERDE);
    doc.rect(margen, 34, contenidoW, 0.8, 'F');

    // ---------- Título ----------
    doc.setTextColor(...OSCURO);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('REPORTE DE TRANSFERENCIA ENTRE ALMACENES', margen, 47);

    // ---------- Datos generales ----------
    let y = 54;
    const franjaH = 16;
    doc.setDrawColor(...LINEA);
    doc.setLineWidth(0.3);
    doc.roundedRect(margen, y, contenidoW, franjaH, 2, 2, 'D');

    const datosFranja: [string, string, number][] = [
      ['FECHA', fmtFecha(datos.fecha), 0],
      ['HORA', fmtHora(datos.fecha), 42],
      ['REGISTRADO POR', datos.usuario || '-', 84]
    ];
    datosFranja.forEach(([k, v, dx], i) => {
      const x = margen + 6 + dx;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.setTextColor(...GRIS);
      doc.text(k, x, y + 6);
      doc.setFontSize(10.5);
      doc.setTextColor(...OSCURO);
      const maxW = i === 2 ? contenidoW - 84 - 10 : 36;
      doc.text(String(doc.splitTextToSize(v, maxW)[0]), x, y + 12);
      if (i > 0) {
        doc.setDrawColor(...LINEA);
        doc.line(x - 4, y + 4, x - 4, y + franjaH - 4);
      }
    });

    // ---------- Origen -> Destino ----------
    y += franjaH + 8;
    const origenes = Array.from(new Set(datos.cilindros.map(c => c.origen)));
    const textoOrigen = origenes.length === 1 ? origenes[0] : `VARIOS ALMACENES (${origenes.length})`;

    const cajaW = (contenidoW - 20) / 2;
    const cajaH = 20;
    const dibujaCaja = (x: number, titulo: string, nombre: string) => {
      doc.setDrawColor(...LINEA);
      doc.setLineWidth(0.3);
      doc.roundedRect(x, y, cajaW, cajaH, 2, 2, 'D');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(...GRIS);
      doc.text(titulo, x + 5, y + 7);
      doc.setFontSize(12);
      doc.setTextColor(...OSCURO);
      doc.text(String(doc.splitTextToSize(nombre || '-', cajaW - 10)[0]), x + 5, y + 14.5);
    };
    dibujaCaja(margen, origenes.length === 1 ? 'ALMACÉN DE ORIGEN' : 'ORIGEN', textoOrigen);
    dibujaCaja(ancho - margen - cajaW, 'ALMACÉN DE DESTINO', datos.destino);

    // Flecha simple
    const cx = ancho / 2, cy = y + cajaH / 2;
    doc.setDrawColor(...GRIS);
    doc.setFillColor(...GRIS);
    doc.setLineWidth(0.6);
    doc.line(cx - 4, cy, cx + 1, cy);
    doc.triangle(cx + 4, cy, cx + 0.6, cy - 2.4, cx + 0.6, cy + 2.4, 'F');

    y += cajaH + 11;

    // ---------- Tabla de cilindros ----------
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...OSCURO);
    doc.text(`Cilindros transferidos (${datos.cilindros.length})`, margen, y);

    const cols = [
      { t: 'N.º', x: margen + 4, w: 12 },
      { t: 'N.º de serie', x: margen + 18, w: 44 },
      { t: 'Tipo de gas', x: margen + 66, w: 38 },
      { t: 'Marca', x: margen + 108, w: 30 },
      { t: 'Salió de', x: margen + 140, w: 40 }
    ];
    const filaH = 8;
    const dibujaEncabezado = (yy: number) => {
      doc.setFillColor(...FONDO_TABLA);
      doc.rect(margen, yy, contenidoW, filaH + 0.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(...OSCURO);
      cols.forEach(c => doc.text(c.t, c.x, yy + 5.5));
    };

    let yt = y + 4;
    dibujaEncabezado(yt);
    yt += filaH + 1;
    datos.cilindros.forEach((c, i) => {
      if (yt + filaH > alto - 24) {
        doc.addPage();
        yt = 20;
        dibujaEncabezado(yt);
        yt += filaH + 1;
      }
      doc.setDrawColor(...LINEA);
      doc.setLineWidth(0.2);
      doc.line(margen, yt + filaH, ancho - margen, yt + filaH);

      const base = yt + 5.4;
      doc.setFontSize(9);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(...GRIS);
      doc.text(String(i + 1), cols[0].x, base);

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(...OSCURO);
      doc.text(String(doc.splitTextToSize(c.numero_serie, cols[1].w)[0]), cols[1].x, base);

      doc.setFont('helvetica', 'normal');
      doc.text(String(doc.splitTextToSize(c.tipo_gas || 'NO ESPECIFICADO', cols[2].w)[0]), cols[2].x, base);
      doc.text(String(doc.splitTextToSize(c.marca || '-', cols[3].w)[0]), cols[3].x, base);
      doc.text(String(doc.splitTextToSize(c.origen || '-', cols[4].w)[0]), cols[4].x, base);
      yt += filaH;
    });

    y = yt + 7;

    // Total
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...OSCURO);
    doc.text(`TOTAL: ${datos.cilindros.length} CILINDRO(S)`, ancho - margen, y, { align: 'right' });
    y += 10;

    // ---------- Observaciones ----------
    if (datos.observaciones) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      const lineas: string[] = doc.splitTextToSize(datos.observaciones, contenidoW - 14);
      const obsH = 11 + lineas.length * 4.6;
      if (y + obsH > alto - 60) { doc.addPage(); y = 20; }
      doc.setDrawColor(...LINEA);
      doc.setLineWidth(0.3);
      doc.roundedRect(margen, y, contenidoW, obsH, 2, 2, 'D');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(...GRIS);
      doc.text('OBSERVACIONES', margen + 5, y + 6.5);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      doc.setTextColor(...OSCURO);
      doc.text(lineas, margen + 5, y + 12);
      y += obsH + 6;
    }

    // ---------- Firmas ----------
    if (y > alto - 55) { doc.addPage(); y = 20; }
    const yFirma = Math.max(y + 24, alto - 42);
    doc.setDrawColor(...GRIS);
    doc.setLineWidth(0.3);
    const fW = 62;
    doc.line(margen + 8, yFirma, margen + 8 + fW, yFirma);
    doc.line(ancho - margen - 8 - fW, yFirma, ancho - margen - 8, yFirma);
    // Firmas hechas en pantalla (si las hay), sobre su línea
    const firmaW = 44, firmaH = 22;
    if (datos.firmaEntrega) doc.addImage(datos.firmaEntrega, 'PNG', margen + 8 + (fW - firmaW) / 2, yFirma - firmaH - 1, firmaW, firmaH);
    if (datos.firmaRecibe) doc.addImage(datos.firmaRecibe, 'PNG', ancho - margen - 8 - fW + (fW - firmaW) / 2, yFirma - firmaH - 1, firmaW, firmaH);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...GRIS);
    doc.text('ENTREGADO POR', margen + 8 + fW / 2, yFirma + 5, { align: 'center' });
    doc.text('RECIBIDO POR', ancho - margen - 8 - fW / 2, yFirma + 5, { align: 'center' });

    // ---------- Pie de página ----------
    const paginas = doc.getNumberOfPages();
    for (let p = 1; p <= paginas; p++) {
      doc.setPage(p);
      doc.setDrawColor(...LINEA);
      doc.setLineWidth(0.3);
      doc.line(margen, alto - 12, ancho - margen, alto - 12);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(...GRIS);
      doc.text('ELECTRAMETAL NORPERÚ S.A.C.', margen, alto - 6);
      doc.text(`Página ${p} de ${paginas}`, ancho - margen, alto - 6, { align: 'right' });
    }

    return doc;
  }

  async mostrarToast(mensaje: string, color: string) {
    const toast = await this.toastController.create({ message: mensaje, duration: 3200, color, position: 'bottom' });
    await toast.present();
  }
}