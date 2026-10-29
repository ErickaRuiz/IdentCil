import { Component, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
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
  IonSpinner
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
  chevronDownOutline
} from 'ionicons/icons';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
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
}

interface HistorialItem {
  id: number;
  fecha: Date;
  destino: string;
  usuario: string | null;
  observaciones: string | null;
  cantidad: number;
  cilindros: { numero_serie: string; origen: string }[];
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
    IonSpinner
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
  vistaPdf: SafeResourceUrl | null = null;
  vistaPdfItem: HistorialItem | null = null;
  private vistaPdfUrlCruda: string | null = null;

  constructor(
    private supabaseService: SupabaseService,
    private toastController: ToastController,
    private cdr: ChangeDetectorRef,
    private sanitizer: DomSanitizer
  ) {
    addIcons({
      swapHorizontalOutline, scanOutline, searchOutline, closeCircle, trashOutline,
      cubeOutline, checkmarkCircle, ellipseOutline, storefrontOutline,
      documentTextOutline, addCircleOutline, alertCircle, businessOutline,
      timeOutline, chevronDownOutline
    });
  }

  async ionViewWillEnter() {
    await this.cargarAlmacenes();
    await this.cargarCilindrosDelOrigen();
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

    this.guardando = true;
    this.cdr.detectChanges();

    const { nombre, email } = await this.usuarioActual();
    const quien = nombre || email;
    const lista = [...this.seleccionados];

    try {
      const { data, error } = await this.supabaseService.supabase
        .from('transferencias_almacenes')
        .insert({
          almacen_destino_id: Number(this.destinoId),
          cilindros_transferidos: lista.map(c => ({
            numero_serie: c.numero_serie,
            almacen_origen_id: c.almacenId,
            registrado_por: quien
          })),
          cantidad: lista.length,
          observaciones: this.observaciones.trim() || null,
          usuario_email: email
        })
        .select('id, created_at')
        .single();
      if (error) throw error;

      this.ultima = {
        id: data?.id ?? null,
        fecha: data?.created_at ? new Date(data.created_at) : new Date(),
        destino: this.nombreAlmacen(this.destinoId),
        usuario: quien,
        observaciones: this.observaciones.trim() || null,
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
        .select('id, almacen_destino_id, cilindros_transferidos, cantidad, observaciones, usuario_email, created_at')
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
      doc.save(`Transferencia_${String(h.id).padStart(6, '0')}.pdf`);
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      if (!/cancel/i.test(msg)) this.mostrarToast('No se pudo generar el reporte: ' + msg, 'danger');
    } finally {
      this.pdfHistorialId = null;
      this.cdr.detectChanges();
    }
  }

  // Muestra en pantalla cómo se ve el PDF de esa transferencia
  async verReporteDeHistorial(h: HistorialItem) {
    if (this.pdfHistorialId !== null || this.verPdfId !== null) return;
    this.verPdfId = h.id;
    this.cdr.detectChanges();
    try {
      const doc = await this.generarPdf(await this.datosDeHistorial(h));
      this.liberarVista();
      this.vistaPdfUrlCruda = URL.createObjectURL(doc.output('blob'));
      this.vistaPdf = this.sanitizer.bypassSecurityTrustResourceUrl(this.vistaPdfUrlCruda);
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
    if (this.vistaPdfUrlCruda) URL.revokeObjectURL(this.vistaPdfUrlCruda);
    this.vistaPdfUrlCruda = null;
    this.vistaPdf = null;
    this.vistaPdfItem = null;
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

      doc.save(nombre);
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      if (!/cancel/i.test(msg)) this.mostrarToast('No se pudo generar el reporte: ' + msg, 'danger');
    } finally {
      this.generandoPdf = false;
      this.cdr.detectChanges();
    }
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
    const VERDE_CLARO: RGB = [232, 245, 238];
    const MORADO: RGB = [124, 58, 237];
    const MORADO_CLARO: RGB = [243, 239, 255];
    const GRIS: RGB = [100, 116, 139];
    const OSCURO: RGB = [30, 41, 59];
    const LINEA: RGB = [226, 232, 240];

    // Color del punto según el tipo de gas
    const colorGas = (tipo: string | null): RGB => {
      switch (this.claseGas(tipo)) {
        case 'gas-oxigeno': return [22, 163, 74];
        case 'gas-nitrogeno': return [234, 179, 8];
        case 'gas-acetileno': return [220, 38, 38];
        case 'gas-co2': return [107, 114, 128];
        case 'gas-argon': return [146, 64, 14];
        case 'gas-mezcla': return [180, 120, 60];
        default: return [148, 163, 184];
      }
    };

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

    // ---------- Cabecera ----------
    doc.setFillColor(...VERDE);
    doc.rect(0, 0, ancho, 40, 'F');
    doc.setFillColor(...MORADO);
    doc.rect(0, 40, ancho, 1.6, 'F');

    const logo = await this.cargarLogo();
    let xTexto = margen;
    if (logo) {
      const maxH = 24, maxW = 50;
      const esc = Math.min(maxW / logo.w, maxH / logo.h);
      const w = logo.w * esc, h = logo.h * esc;
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(margen, (40 - h - 6) / 2, w + 6, h + 6, 3, 3, 'F');
      doc.addImage(logo.data, 'PNG', margen + 3, (40 - h) / 2, w, h);
      xTexto = margen + w + 14;
    }
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.text('ELECTRAMETAL', xTexto, 18);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    doc.text('NORPERÚ S.A.C.', xTexto, 24.5);

    // Tarjeta con el número de transferencia
    const nW = 42, nH = 20, nX = ancho - margen - nW, nY = 10;
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(nX, nY, nW, nH, 3, 3, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...GRIS);
    doc.text('TRANSFERENCIA N.º', nX + nW / 2, nY + 6.5, { align: 'center' });
    doc.setFontSize(16);
    doc.setTextColor(...VERDE);
    doc.text(numero, nX + nW / 2, nY + 15.5, { align: 'center' });

    // ---------- Título ----------
    doc.setTextColor(...OSCURO);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text('REPORTE DE TRANSFERENCIA ENTRE ALMACENES', margen, 54);
    doc.setFillColor(...MORADO);
    doc.roundedRect(margen, 57, 32, 1.2, 0.6, 0.6, 'F');

    // ---------- Datos generales (franja) ----------
    let y = 64;
    const franjaH = 17;
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(...LINEA);
    doc.setLineWidth(0.3);
    doc.roundedRect(margen, y, contenidoW, franjaH, 3, 3, 'FD');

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
      doc.text(k, x, y + 6.5);
      doc.setFontSize(10.5);
      doc.setTextColor(...OSCURO);
      const maxW = i === 2 ? contenidoW - 84 - 10 : 36;
      doc.text(String(doc.splitTextToSize(v, maxW)[0]), x, y + 12.5);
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
    const cajaH = 22;
    const dibujaCaja = (x: number, titulo: string, nombre: string, color: RGB, fondo: RGB) => {
      doc.setFillColor(...fondo);
      doc.roundedRect(x, y, cajaW, cajaH, 3, 3, 'F');
      doc.setFillColor(...color);
      doc.roundedRect(x, y, 2.2, cajaH, 1.1, 1.1, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(...GRIS);
      doc.text(titulo, x + 7, y + 7.5);
      doc.setFontSize(12.5);
      doc.setTextColor(...OSCURO);
      doc.text(String(doc.splitTextToSize(nombre || '-', cajaW - 12)[0]), x + 7, y + 15.5);
    };
    dibujaCaja(margen, origenes.length === 1 ? 'ALMACÉN DE ORIGEN' : 'ORIGEN', textoOrigen, VERDE, VERDE_CLARO);
    dibujaCaja(ancho - margen - cajaW, 'ALMACÉN DE DESTINO', datos.destino, MORADO, MORADO_CLARO);

    // Flecha en círculo
    const cx = ancho / 2, cy = y + cajaH / 2;
    doc.setFillColor(...MORADO);
    doc.circle(cx, cy, 6, 'F');
    doc.setDrawColor(255, 255, 255);
    doc.setFillColor(255, 255, 255);
    doc.setLineWidth(0.9);
    doc.line(cx - 3, cy, cx + 1, cy);
    doc.triangle(cx + 3.4, cy, cx + 0.4, cy - 2.2, cx + 0.4, cy + 2.2, 'F');

    y += cajaH + 11;

    // ---------- Tabla de cilindros ----------
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...OSCURO);
    doc.text('Cilindros transferidos', margen, y);
    const tituloW = doc.getTextWidth('Cilindros transferidos');
    const cantTxt = String(datos.cilindros.length);
    const pillW = 6 + cantTxt.length * 2;
    doc.setFillColor(...MORADO);
    doc.roundedRect(margen + tituloW + 3, y - 4.8, pillW, 6.2, 3.1, 3.1, 'F');
    doc.setFontSize(8.5);
    doc.setTextColor(255, 255, 255);
    doc.text(cantTxt, margen + tituloW + 3 + pillW / 2, y - 0.4, { align: 'center' });

    const cols = [
      { t: 'N.º', x: margen + 4, w: 12 },
      { t: 'N.º de serie', x: margen + 18, w: 44 },
      { t: 'Tipo de gas', x: margen + 66, w: 38 },
      { t: 'Marca', x: margen + 108, w: 30 },
      { t: 'Salió de', x: margen + 140, w: 40 }
    ];
    const filaH = 8;
    const dibujaEncabezado = (yy: number) => {
      doc.setFillColor(...VERDE);
      doc.roundedRect(margen, yy, contenidoW, filaH + 0.5, 2, 2, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(255, 255, 255);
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
      if (i % 2 === 0) {
        doc.setFillColor(247, 250, 248);
        doc.rect(margen, yt, contenidoW, filaH, 'F');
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

      doc.setFillColor(...colorGas(c.tipo_gas));
      doc.circle(cols[2].x + 1.2, yt + 4, 1.4, 'F');
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(...OSCURO);
      doc.text(String(doc.splitTextToSize(c.tipo_gas || 'NO ESPECIFICADO', cols[2].w - 5)[0]), cols[2].x + 4.5, base);

      doc.text(String(doc.splitTextToSize(c.marca || '-', cols[3].w)[0]), cols[3].x, base);
      doc.text(String(doc.splitTextToSize(c.origen || '-', cols[4].w)[0]), cols[4].x, base);
      yt += filaH;
    });

    y = yt + 7;

    // Total
    const totTxt = `TOTAL: ${datos.cilindros.length} CILINDRO(S)`;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    const totW = doc.getTextWidth(totTxt) + 10;
    doc.setFillColor(...MORADO);
    doc.roundedRect(ancho - margen - totW, y - 5.5, totW, 8, 4, 4, 'F');
    doc.setTextColor(255, 255, 255);
    doc.text(totTxt, ancho - margen - totW / 2, y - 0.2, { align: 'center' });
    y += 10;

    // ---------- Observaciones ----------
    if (datos.observaciones) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      const lineas: string[] = doc.splitTextToSize(datos.observaciones, contenidoW - 14);
      const obsH = 11 + lineas.length * 4.6;
      if (y + obsH > alto - 60) { doc.addPage(); y = 20; }
      doc.setFillColor(...MORADO_CLARO);
      doc.roundedRect(margen, y, contenidoW, obsH, 3, 3, 'F');
      doc.setFillColor(...MORADO);
      doc.roundedRect(margen, y, 2.2, obsH, 1.1, 1.1, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(...GRIS);
      doc.text('OBSERVACIONES', margen + 7, y + 6.5);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      doc.setTextColor(...OSCURO);
      doc.text(lineas, margen + 7, y + 12);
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
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...GRIS);
    doc.text('ENTREGADO POR', margen + 8 + fW / 2, yFirma + 5, { align: 'center' });
    doc.text('RECIBIDO POR', ancho - margen - 8 - fW / 2, yFirma + 5, { align: 'center' });

    // ---------- Pie de página ----------
    const paginas = doc.getNumberOfPages();
    for (let p = 1; p <= paginas; p++) {
      doc.setPage(p);
      doc.setFillColor(...VERDE);
      doc.rect(0, alto - 12, ancho, 12, 'F');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(255, 255, 255);
      doc.text('ELECTRAMETAL NORPERÚ S.A.C.', margen, alto - 5);
      doc.text(`Página ${p} de ${paginas}`, ancho - margen, alto - 5, { align: 'right' });
    }

    return doc;
  }

  async mostrarToast(mensaje: string, color: string) {
    const toast = await this.toastController.create({ message: mensaje, duration: 3200, color, position: 'bottom' });
    await toast.present();
  }
}