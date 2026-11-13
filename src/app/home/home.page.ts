import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ToastController } from '@ionic/angular';
import {
  IonHeader,
  IonToolbar,
  IonButtons,
  IonMenuButton,
  IonContent,
  IonCard,
  IonCardContent,
  IonIcon,
  IonButton,
  IonSpinner
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  arrowDownCircleOutline,
  arrowUpCircleOutline,
  documentTextOutline,
  logOutOutline,
  businessOutline,
  peopleOutline,
  exitOutline,
  barcodeOutline,
  searchOutline,
  scanOutline,
  closeCircle,
  checkmarkCircle,
  alertCircle,
  helpCircle,
  locationOutline,
  flaskOutline,
  chevronForwardOutline,
  cubeOutline,
  timeOutline, storefrontOutline, swapHorizontalOutline, notificationsOutline, logoWhatsapp, mailOutline, cartOutline } from 'ionicons/icons';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import { MENSAJE_ESCANER_DESCARGANDO, prepararEscanerQR } from '../services/escaner-qr';
import { SupabaseService } from '../services/supabase';
import { obtenerEstado, cargarEstados, estaDentro, haSalido, normalizarSerie, EstadoCilindro } from '../services/cilindro-estado';

interface ResultadoCilindro {
  cilindro: any;
  // DENTRO: está en un almacén | FUERA: salió de planta | SIN_MOVIMIENTOS: sin ingreso/salida | CONSULTANDO: cargando
  situacion: 'DENTRO' | 'FUERA' | 'SIN_MOVIMIENTOS' | 'CONSULTANDO';
  almacenNombre: string | null;
  destino: string | null;   // con quién está cuando salió
  fecha: string | null;     // fecha del último movimiento (dd/mm/aaaa), si el estado la trae
  estadoCilindro: string | null; // estado con el que se registró el cilindro (ej. LLENO, VACÍO...)
  viaTransferencia?: boolean;    // true si el almacén actual viene de una transferencia entre almacenes
}

// Un préstamo por vencer (o vencido) que aún tiene cilindros con el cliente
interface RecordatorioPrestamo {
  salidaId: any;
  clienteId: any;
  cliente: string;
  telefono: string;
  email: string;
  medio: string;               // WHATSAPP o CORREO (el que se registró para ese cliente)
  vence: Date;
  cilindros: { serie: string; gas: string }[];
  pago: { moneda: string; total: number | null; aCuenta: number | null; restante: number | null } | null;
}

@Component({
  selector: 'app-home',
  templateUrl: './home.page.html',
  styleUrls: ['./home.page.scss'],
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonMenuButton,
    IonContent,
    IonCard,
    IonCardContent,
    IonIcon,
    IonButton,
    IonSpinner
  ]
})
export class HomePage implements OnInit, OnDestroy {
  saludo: string = 'Bienvenido';
  nombre: string = 'Usuario';

  // ---------------- Buscador de cilindro ----------------
  serieBusqueda: string = '';
  buscando: boolean = false;
  noEncontrado: boolean = false;
  sugerencias: any[] = [];
  resultado: ResultadoCilindro | null = null;

  // ---------------- Recordatorios de préstamos ----------------
  readonly MINUTOS_AVISO = 60;   // aparece en la lista cuando faltan estos minutos o menos para que venza
  readonly EMPRESA_NOMBRE = 'ELECTRAMETAL NORPERU SAC';
  recordatorios: RecordatorioPrestamo[] = [];
  cargandoRecordatorios: boolean = false;
  ahora: number = Date.now();
  private timerReloj: any = null;
  private timerCarga: any = null;
  private ultimaCantidadAvisada: number = 0;

  // Nombres de los almacenes (id -> nombre), se cargan una sola vez
  private almacenesNombre: { [id: number]: string } | null = null;

  private readonly COLUMNAS_CILINDRO = `
    numero_serie, tipo_gas, marca, anio_fabricacion, unidad_medida,
    peso, ancho_diametro, largo_altura, litros, contenido, color, ph,
    procedencia,
    clientes ( nombre_razon_social, tipo_documento, num_documento ),
    proveedores ( razon_social, ruc )
  `;

  constructor(
    private router: Router,
    private supabaseService: SupabaseService,
    private toastController: ToastController,
    private cdr: ChangeDetectorRef
  ) {
    addIcons({logOutOutline,barcodeOutline,searchOutline,closeCircle,scanOutline,helpCircle,chevronForwardOutline,flaskOutline,checkmarkCircle,alertCircle,cubeOutline,businessOutline,arrowDownCircleOutline,exitOutline,arrowUpCircleOutline,storefrontOutline,peopleOutline,timeOutline,documentTextOutline,locationOutline,swapHorizontalOutline,notificationsOutline,logoWhatsapp,mailOutline,cartOutline});
  }

  async ngOnInit() {
    await this.obtenerDatosUsuario();
  }

  ionViewWillEnter() {
    this.obtenerDatosUsuario();
    this.iniciarRecordatorios();

    // Si había un cilindro buscado, se vuelve a consultar para traer los datos actualizados
    // (por ejemplo, después de editar un proveedor en otra pantalla)
    if ((this.serieBusqueda || '').trim() && (this.resultado || this.sugerencias.length > 0)) {
      this.buscarCilindro();
    }
  }

  ionViewWillLeave() {
    this.detenerRecordatorios();
  }

  ngOnDestroy() {
    this.detenerRecordatorios();
  }

  // ======================= RECORDATORIOS DE PRÉSTAMOS =======================

  /** Carga la lista, refresca los datos cada 5 min y actualiza los "minutos" cada 30 s. */
  private iniciarRecordatorios() {
    this.detenerRecordatorios();
    this.cargarRecordatorios();
    this.timerReloj = setInterval(() => {
      this.ahora = Date.now();
      this.cdr.detectChanges();
    }, 30000);
    this.timerCarga = setInterval(() => this.cargarRecordatorios(), 300000);
  }

  private detenerRecordatorios() {
    if (this.timerReloj) { clearInterval(this.timerReloj); this.timerReloj = null; }
    if (this.timerCarga) { clearInterval(this.timerCarga); this.timerCarga = null; }
  }

  /**
   * Busca los préstamos que vencen dentro de MINUTOS_AVISO (o que ya vencieron) y que todavía
   * tienen cilindros afuera, con el mismo cliente. Los que ya se recogieron no aparecen.
   */
  async cargarRecordatorios() {
    if (this.cargandoRecordatorios) return;
    this.cargandoRecordatorios = true;

    try {
      const limite = new Date(Date.now() + this.MINUTOS_AVISO * 60000).toISOString();
      const { data: salidas, error } = await this.supabaseService.supabase
        .from('salida_cilindros')
        .select('*')
        .not('vencimiento_at', 'is', null)
        .not('cliente_id', 'is', null)
        .lte('vencimiento_at', limite);

      if (error || !salidas) {
        console.warn('No se pudieron leer los préstamos:', error);
        return;
      }
      if (salidas.length === 0) {
        this.recordatorios = [];
        this.ultimaCantidadAvisada = 0;
        return;
      }

      const estados = await cargarEstados(this.supabaseService.supabase);

      // Salidas candidatas por serie
      const candidatasPorSerie = new Map<string, any[]>();
      salidas.forEach((sal: any) => {
        const cils = Array.isArray(sal.cilindros_egresados) ? sal.cilindros_egresados : [];
        cils.forEach((x: any) => {
          const serie = normalizarSerie(x?.numero_serie || x?.numeroSerie || x?.serie || '');
          if (!serie) return;
          candidatasPorSerie.set(serie, [...(candidatasPorSerie.get(serie) || []), sal]);
        });
      });

      const tiempo = (sal: any): number => {
        const v = sal.created_at || sal.fecha_salida || sal.fecha_registro || sal.fecha;
        return v ? new Date(v).getTime() : NaN;
      };

      const porSalida = new Map<string, RecordatorioPrestamo>();

      candidatasPorSerie.forEach((lista, serie) => {
        const est: EstadoCilindro | undefined = estados.get(serie);
        if (!est || !haSalido(est)) return;                    // ya regresó o nunca salió

        const delCliente = lista.filter((sal: any) => sal.cliente_id === est.clienteId);
        if (delCliente.length === 0) return;                   // ahora lo tiene otro

        const distancia = (sal: any) => {
          const t = tiempo(sal);
          return isFinite(t) ? Math.abs(t - est.ms) : Infinity;
        };
        const sal = delCliente.reduce((a: any, b: any) => (distancia(b) < distancia(a) ? b : a));
        if (isFinite(distancia(sal)) && distancia(sal) > 12 * 3600000) return; // su última salida fue otra

        const clave = String(sal.id);
        if (!porSalida.has(clave)) {
          const vence = new Date(sal.vencimiento_at);
          if (isNaN(vence.getTime())) return;
          porSalida.set(clave, {
            salidaId: sal.id,
            clienteId: sal.cliente_id,
            cliente: 'Cliente',
            telefono: '',
            email: '',
            medio: '',
            vence,
            cilindros: [],
            pago: sal.garantia_total !== null && sal.garantia_total !== undefined ? {
              moneda: sal.garantia_moneda || 'PEN',
              total: sal.garantia_total ?? null,
              aCuenta: sal.garantia_monto ?? null,
              restante: sal.garantia_restante ?? null
            } : null
          });
        }

        const gas = (est as any).tipoGas || '';
        porSalida.get(clave)!.cilindros.push({ serie: est.serie || serie, gas });
      });

      const lista = Array.from(porSalida.values());

      // Datos del cliente (nombre y contacto) en una sola consulta
      const ids = Array.from(new Set(lista.map(r => r.clienteId)));
      if (ids.length > 0) {
        const { data: clientes, error: errCli } = await this.supabaseService.supabase
          .from('clientes')
          .select('*')
          .in('id', ids);

        if (errCli) {
          console.warn('No se pudieron leer los clientes de los recordatorios:', errCli);
        } else {
          const mapa: { [id: string]: any } = {};
          (clientes || []).forEach((cli: any) => { mapa[String(cli.id)] = cli; });
          lista.forEach(r => {
            const cli = mapa[String(r.clienteId)];
            if (!cli) return;
            r.cliente = cli.nombre_razon_social || cli.razon_social || cli.nombre || 'Cliente';
            r.telefono = String(cli.telefono || cli.celular || cli.whatsapp || '').trim();
            r.email = String(cli.email || cli.correo || '').trim();
            r.medio = cli.medio_alerta || '';
          });
        }
      }

      lista.sort((a, b) => a.vence.getTime() - b.vence.getTime());
      this.recordatorios = lista;
      this.ahora = Date.now();

      // Aviso en pantalla cuando aparecen recordatorios nuevos
      if (lista.length > this.ultimaCantidadAvisada) {
        this.mostrarToast(
          lista.length === 1
            ? 'Tienes 1 préstamo por avisar al cliente.'
            : `Tienes ${lista.length} préstamos por avisar a los clientes.`,
          'warning'
        );
      }
      this.ultimaCantidadAvisada = lista.length;
    } catch (err) {
      console.warn('Error al cargar los recordatorios:', err);
    } finally {
      this.cargandoRecordatorios = false;
      this.cdr.detectChanges();
    }
  }

  minutosRestantes(r: RecordatorioPrestamo): number {
    return Math.round((r.vence.getTime() - this.ahora) / 60000);
  }

  estaVencido(r: RecordatorioPrestamo): boolean {
    return this.minutosRestantes(r) < 0;
  }

  private formatoDuracion(min: number): string {
    if (min < 60) return `${min} min`;
    if (min < 1440) {
      const h = Math.floor(min / 60);
      const m = min % 60;
      return m > 0 ? `${h} h ${m} min` : `${h} h`;
    }
    const d = Math.floor(min / 1440);
    return d === 1 ? '1 día' : `${d} días`;
  }

  textoTiempo(r: RecordatorioPrestamo): string {
    const m = this.minutosRestantes(r);
    if (m === 0) return 'Vence ahora';
    return m > 0 ? `Vence en ${this.formatoDuracion(m)}` : `Venció hace ${this.formatoDuracion(-m)}`;
  }

  formatoFechaHora(d: Date): string {
    return d.toLocaleString('es-PE', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: true
    });
  }

  private formatoMonto(moneda: string, n: any): string {
    return `${moneda === 'USD' ? 'US$' : 'S/'} ${Number(n).toFixed(2)}`;
  }

  textoCilindros(r: RecordatorioPrestamo): string {
    return r.cilindros.map(c => c.serie).join(', ');
  }

  textoRestante(r: RecordatorioPrestamo): string {
    const p = r.pago;
    if (!p || p.total === null || p.aCuenta === null) return '';
    const restante = p.restante ?? (p.total - p.aCuenta);
    return `Resta por pagar: ${this.formatoMonto(p.moneda, restante)}`;
  }

  irARecordatorios() {
    document.getElementById('seccion-recordatorios')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /** Abre WhatsApp (o el correo, según lo registrado) con el recordatorio ya escrito. */
  recordarCliente(r: RecordatorioPrestamo) {
    const plural = r.cilindros.length > 1;
    const series = r.cilindros
      .map(c => `${c.serie}${c.gas ? ' (' + c.gas + ')' : ''}`)
      .join(', ');

    let bloque = `• ${plural ? 'Cilindros' : 'Cilindro'} N° ${series}` +
      `\n   Fecha de término del préstamo: ${this.formatoFechaHora(r.vence)}${this.estaVencido(r) ? ' (ya venció)' : ''}`;
    if (r.pago && r.pago.total !== null && r.pago.aCuenta !== null) {
      const restante = r.pago.restante ?? (r.pago.total - r.pago.aCuenta);
      bloque += `\n   Monto total: ${this.formatoMonto(r.pago.moneda, r.pago.total)}` +
                `\n   Dejó a cuenta: ${this.formatoMonto(r.pago.moneda, r.pago.aCuenta)}` +
                `\n   Resta por pagar: ${this.formatoMonto(r.pago.moneda, restante)}`;
    }

    const mensaje =
      `Hola ${r.cliente}, le saludamos de ${this.EMPRESA_NOMBRE}. Le recordamos que tiene en su poder:\n\n` +
      `${bloque}\n\nLe agradecemos coordinar su devolución. Gracias.`;

    const telefono = this.normalizarTelefonoPeru(r.telefono);
    const prefiereCorreo = r.medio === 'CORREO' || (!telefono && !!r.email);

    if (prefiereCorreo) {
      if (!/^\S+@\S+\.\S+$/.test(r.email)) {
        this.mostrarToast('Este cliente no tiene un correo válido registrado.', 'warning');
        return;
      }
      const asunto = `Recordatorio de devolución de cilindros - ${this.EMPRESA_NOMBRE}`;
      window.open(`mailto:${r.email}?subject=${encodeURIComponent(asunto)}&body=${encodeURIComponent(mensaje)}`, '_blank');
      return;
    }

    if (!telefono) {
      this.mostrarToast('Este cliente no tiene un teléfono registrado.', 'warning');
      return;
    }
    window.open(`https://wa.me/${telefono}?text=${encodeURIComponent(mensaje)}`, '_blank');
  }

  /** Deja solo dígitos y agrega el 51 de Perú si falta (celular de 9 dígitos). */
  private normalizarTelefonoPeru(valor: string): string {
    const digitos = String(valor || '').replace(/\D/g, '');
    if (digitos.length === 9) return '51' + digitos;
    if (digitos.length === 11 && digitos.startsWith('51')) return digitos;
    return digitos.length >= 9 ? digitos : '';
  }

  private async mostrarToast(mensaje: string, color: string) {
    const toast = await this.toastController.create({ message: mensaje, duration: 3000, color, position: 'bottom' });
    await toast.present();
  }

  async obtenerDatosUsuario() {
    // 1. Lectura inmediata local
    const localNombre = localStorage.getItem('nombreUsuario');
    const localSaludo = localStorage.getItem('saludoUsuario');

    if (localNombre) this.nombre = localNombre;
    if (localSaludo) this.saludo = localSaludo;

    // 2. Obtener usuario directo de Supabase
    try {
      const user = await this.supabaseService.getUser();

      if (user) {
        if (user.email) {
          localStorage.setItem('emailUsuario', user.email);
        }

        const metadata = user.user_metadata;
        if (metadata) {
          if (metadata['nombre']) {
            this.nombre = metadata['nombre'];
            localStorage.setItem('nombreUsuario', this.nombre);
          }

          if (metadata['saludo']) {
            this.saludo = metadata['saludo'];
          } else if (metadata['genero']) {
            this.saludo = metadata['genero'] === 'Femenino' ? 'Bienvenida' : 'Bienvenido';
          }
          localStorage.setItem('saludoUsuario', this.saludo);
        }
      }
    } catch (e) {
      console.error('Error al obtener usuario:', e);
    }
  }

  async navegarA(ruta: string) {
    try {
      const abrio = await this.router.navigate([ruta]);
      if (!abrio) this.mostrarToast('No se pudo abrir la pantalla (' + ruta + ').', 'warning');
    } catch (err: any) {
      // Ej.: la ruta no está registrada en app.routes.ts
      this.mostrarToast('No se pudo abrir ' + ruta + ': ' + (err?.message || err), 'danger');
    }
  }

  async cerrarSesion() {
    localStorage.clear();
    await this.supabaseService.signOut();
    this.router.navigate(['/login']);
  }

  // =====================================================
  //                BUSCADOR DE CILINDRO
  // =====================================================

  // Al tocar el campo se cargan los nombres de almacenes en segundo plano
  precargarUbicaciones() {
    this.obtenerNombresAlmacenes().catch(() => { });
  }

  limpiarBusqueda() {
    this.serieBusqueda = '';
    this.noEncontrado = false;
    this.sugerencias = [];
    this.resultado = null;
  }

  async buscarCilindro() {
    const termino = (this.serieBusqueda || '').trim();
    if (!termino) return;

    this.buscando = true;
    this.noEncontrado = false;
    this.sugerencias = [];
    this.resultado = null;
    this.cdr.detectChanges();

    this.precargarUbicaciones();

    try {
      const escapado = termino.replace(/[\\%_]/g, m => '\\' + m);

      // 1) Coincidencia exacta (sin distinguir mayúsculas)
      let { data, error } = await this.supabaseService.supabase
        .from('cilindros')
        .select(this.COLUMNAS_CILINDRO)
        .ilike('numero_serie', escapado)
        .limit(5);

      if (error) throw error;

      // 2) Si no hay exacta, coincidencias parciales
      if (!data || data.length === 0) {
        const parcial = await this.supabaseService.supabase
          .from('cilindros')
          .select(this.COLUMNAS_CILINDRO)
          .ilike('numero_serie', `%${escapado}%`)
          .order('numero_serie', { ascending: true })
          .limit(10);

        if (parcial.error) throw parcial.error;
        data = parcial.data;
      }

      if (!data || data.length === 0) {
        this.noEncontrado = true;
      } else if (data.length === 1) {
        await this.mostrarCilindro(data[0]);
      } else {
        this.sugerencias = data;
      }
    } catch (err) {
      console.error('Error al buscar el cilindro:', err);
      this.noEncontrado = true;
    } finally {
      this.buscando = false;
      this.cdr.detectChanges();
    }
  }

  async elegirSugerencia(cilindro: any) {
    this.sugerencias = [];
    this.serieBusqueda = cilindro.numero_serie;
    await this.mostrarCilindro(cilindro);
  }

  // Muestra los datos del cilindro de inmediato y completa la ubicación al terminar de consultarla.
  // Usa obtenerEstado (un solo cilindro), igual que la pantalla de Ingreso.
  private async mostrarCilindro(cilindro: any) {
    this.resultado = { cilindro, situacion: 'CONSULTANDO', almacenNombre: null, destino: null, fecha: null, estadoCilindro: null };
    this.cdr.detectChanges();

    // Si el propietario es un proveedor guardado en `clientes`, se marca como PROVEEDOR (sin bloquear la pantalla)
    this.resolverTipoPropietario(cilindro).then(() => this.cdr.detectChanges()).catch(() => { });

    try {
      const serie = normalizarSerie(cilindro.numero_serie);

      const [estado, nombres, estadoIngreso] = await Promise.all([
        obtenerEstado(this.supabaseService.supabase, serie),
        this.obtenerNombresAlmacenes(),
        this.obtenerEstadoIngreso(cilindro.numero_serie)
      ]);

      // Si el usuario ya buscó otro cilindro, no se pisa el resultado
      if (!this.resultado || this.resultado.cilindro !== cilindro) return;

      const fecha = this.leerFecha(estado);
      const estadoCilindro = estadoIngreso || this.leerEstadoCilindro(estado, cilindro);

      if (estaDentro(estado)) {
        // Si fue transferido a otro almacén después de ingresar, manda el almacén de destino
        const transf = await this.ubicacionPorTransferencia(cilindro.numero_serie, estado);
        if (!this.resultado || this.resultado.cilindro !== cilindro) return;

        const almacenId = transf ? transf.almacenId : estado.almacenId;
        this.resultado = {
          cilindro,
          situacion: 'DENTRO',
          almacenNombre: almacenId ? (nombres[almacenId] || 'ALMACÉN SIN NOMBRE') : null,
          destino: null,
          fecha: transf ? transf.fecha : fecha,
          estadoCilindro,
          viaTransferencia: !!transf
        };
      } else if (haSalido(estado)) {
        this.resultado = {
          cilindro,
          situacion: 'FUERA',
          almacenNombre: null,
          destino: estado.destino || null,
          fecha,
          estadoCilindro
        };
      } else {
        this.resultado = { cilindro, situacion: 'SIN_MOVIMIENTOS', almacenNombre: null, destino: null, fecha: null, estadoCilindro };
      }
    } catch (err) {
      console.error('Error al consultar la ubicación:', err);
      if (this.resultado && this.resultado.cilindro === cilindro) {
        this.resultado = { cilindro, situacion: 'SIN_MOVIMIENTOS', almacenNombre: null, destino: null, fecha: null, estadoCilindro: null };
      }
    } finally {
      this.cdr.detectChanges();
    }
  }

  // Al registrar un cilindro, el propietario se guarda en `cilindros.cliente_id`; si se eligió un proveedor,
  // este se copia a `clientes` con su RUC. Aquí se compara ese RUC con la tabla `proveedores` para mostrar el tipo real.
  private async resolverTipoPropietario(cilindro: any): Promise<void> {
    const cli = cilindro?.clientes;
    if (!cli || cilindro?.proveedores || cilindro.__esProveedor !== undefined) return;
    const ruc = String(cli.num_documento || '').trim();
    if (!ruc) { cilindro.__esProveedor = false; return; }

    const { data } = await this.supabaseService.supabase
      .from('proveedores')
      .select('ruc, razon_social')
      .eq('ruc', ruc)
      .limit(1)
      .maybeSingle();
    cilindro.__esProveedor = !!data;
    // El nombre vigente es el de `proveedores` (el de `clientes` es una copia de cuando se registró el cilindro)
    cilindro.__nombreProveedor = data?.razon_social || null;
  }

  // Propietario del cilindro: puede ser un CLIENTE o un PROVEEDOR
  obtenerPropietario(cilindro: any): { tipo: string; nombre: string; docTipo: string; docNumero: string; icono: string } | null {
    const cli = cilindro?.clientes;
    const prov = cilindro?.proveedores;

    if (cli) {
      const esProv = !!cilindro.__esProveedor;
      return {
        tipo: esProv ? 'PROVEEDOR' : 'CLIENTE',
        nombre: (esProv && cilindro.__nombreProveedor) || cli.nombre_razon_social || '',
        docTipo: cli.tipo_documento || 'DOC',
        docNumero: cli.num_documento || '-',
        icono: esProv ? 'storefront-outline' : 'business-outline'
      };
    }
    if (prov) {
      return {
        tipo: 'PROVEEDOR',
        nombre: prov.razon_social || '',
        docTipo: 'RUC',
        docNumero: prov.ruc || '-',
        icono: 'storefront-outline'
      };
    }
    return null;
  }

  // Busca en los ingresos el más reciente que contiene esta serie y devuelve el estado
  // con el que se ingresó (LLENO, VACÍO, P.H., etc.), tal como se eligió en la pantalla de Ingreso.
  private async obtenerEstadoIngreso(numeroSerie: string): Promise<string | null> {
    if (!numeroSerie) return null;

    // Se prueba con la serie tal cual y, si es distinta, con la serie normalizada
    const variantes = Array.from(new Set([numeroSerie, normalizarSerie(numeroSerie)])).filter(v => !!v);

    for (const serie of variantes) {
      const estado = await this.consultarEstadoIngreso(serie);
      if (estado) return estado;
    }
    return null;
  }

  private async consultarEstadoIngreso(serie: string): Promise<string | null> {
    try {
      // Para columnas JSONB el filtro debe enviarse como texto JSON
      const filtro = JSON.stringify([{ numero_serie: serie }]);

      let { data, error } = await this.supabaseService.supabase
        .from('ingreso_cilindros')
        .select('estado')
        .contains('cilindros_ingresados', filtro)
        .order('created_at', { ascending: false })
        .limit(1);

      // Si la tabla no tiene created_at, se reintenta sin ordenar
      if (error) {
        const reintento = await this.supabaseService.supabase
          .from('ingreso_cilindros')
          .select('estado')
          .contains('cilindros_ingresados', filtro)
          .limit(1);
        data = reintento.data;
        error = reintento.error;
      }

      if (error) {
        console.error('Error al consultar el estado de ingreso:', error.message);
        return null;
      }
      if (!data || data.length === 0) return null;

      return this.formatearEstadoIngreso(data[0].estado);
    } catch (err) {
      console.error('Error al consultar el estado de ingreso:', err);
      return null;
    }
  }

  // Convierte el valor guardado en un texto legible
  private formatearEstadoIngreso(valor: any): string | null {
    const v = String(valor || '').trim().toUpperCase();
    if (!v) return null;

    const nombres: { [k: string]: string } = {
      'LLENO': 'LLENO',
      'VACIO': 'VACÍO',
      'P.H.': 'PRUEBA HIDROSTÁTICA (P.H.)',
      'CAMBIO_VALVULA': 'CAMBIO DE VÁLVULA',
      'DEVOLUCION': 'DEVOLUCIÓN'
    };
    return nombres[v] || v.replace(/_/g, ' ');
  }

  // Lee el estado con el que se registró el cilindro (acepta varios nombres de campo)
  private leerEstadoCilindro(estado: EstadoCilindro, cilindro: any): string | null {
    const e: any = estado || {};
    const crudo =
      e.estadoCilindro ?? e.estado_cilindro ?? e.estadoIngreso ?? e.estado_ingreso ??
      e.condicion ?? e.estadoLlenado ?? e.estado_llenado ?? e.contenidoEstado ??
      (typeof e.estado === 'string' ? e.estado : null) ??
      cilindro?.estado_cilindro ?? cilindro?.estado ?? null;

    const texto = crudo ? String(crudo).trim() : '';
    return texto ? texto.toUpperCase() : null;
  }

  // Color del estado: LLENO (verde), VACÍO (gris), cualquier otro (ámbar)
  obtenerClaseEstado(estado: string | null | undefined): string {
    if (!estado) return '';
    const v = estado.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    if (v.includes('LLENO')) return 'est-lleno';
    if (v.includes('VACIO')) return 'est-vacio';
    return 'est-otro';
  }

  // Lee la fecha del último movimiento si el estado la trae (acepta varios nombres de campo)
  private leerFecha(estado: EstadoCilindro): string | null {
    const e: any = estado;
    const crudo = e?.fecha ?? e?.fechaMovimiento ?? e?.fecha_movimiento ?? e?.fechaSalida ?? e?.created_at ?? null;
    if (!crudo) return null;

    let d: Date;
    const soloFecha = String(crudo).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (soloFecha) {
      // Se arma con año/mes/día locales para que no se corra un día por la zona horaria
      d = new Date(Number(soloFecha[1]), Number(soloFecha[2]) - 1, Number(soloFecha[3]));
    } else {
      d = new Date(crudo);
    }
    if (isNaN(d.getTime())) return null;

    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    return `${dd}/${mm}/${d.getFullYear()}`;
  }

  // Si el cilindro fue transferido a otro almacén DESPUÉS de su último ingreso, manda el almacén de destino
  private async ubicacionPorTransferencia(numeroSerie: string, estado: any): Promise<{ almacenId: number; fecha: string | null } | null> {
    try {
      const filtro = JSON.stringify([{ numero_serie: numeroSerie }]);
      const { data, error } = await this.supabaseService.supabase
        .from('transferencias_almacenes')
        .select('almacen_destino_id, created_at')
        .contains('cilindros_transferidos', filtro)
        .order('created_at', { ascending: false })
        .limit(1);
      if (error || !data || data.length === 0) return null;

      const fechaTransf = new Date(data[0].created_at);
      if (isNaN(fechaTransf.getTime())) return null;

      // Si el estado trae la fecha de su último movimiento y es posterior, no se aplica la transferencia
      const crudo = estado?.fecha ?? estado?.fechaMovimiento ?? estado?.fecha_movimiento ?? estado?.fechaSalida ?? estado?.created_at ?? null;
      if (crudo) {
        const solo = String(crudo).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        const base = solo ? new Date(Number(solo[1]), Number(solo[2]) - 1, Number(solo[3])) : new Date(crudo);
        if (!isNaN(base.getTime()) && fechaTransf < base) return null;
      }

      return {
        almacenId: Number(data[0].almacen_destino_id),
        fecha: this.leerFecha({ fecha: data[0].created_at } as any)
      };
    } catch {
      return null;
    }
  }

  private async obtenerNombresAlmacenes(): Promise<{ [id: number]: string }> {
    if (this.almacenesNombre) return this.almacenesNombre;

    const { data, error } = await this.supabaseService.supabase
      .from('almacenes')
      .select('id, nombre');

    if (error) throw error;

    const mapa: { [id: number]: string } = {};
    (data || []).forEach((a: any) => { mapa[a.id] = a.nombre; });
    this.almacenesNombre = mapa;
    return mapa;
  }

  // Color según el gas (las mezclas van primero para no confundirlas con ARGÓN)
  obtenerClaseGas(tipoGas: string | null | undefined): string {
    if (!tipoGas) return '';

    const valor = tipoGas
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toUpperCase();

    if (valor.includes('STARGOLD') || valor.includes('STARGOR') || valor.includes('MEZCLA')) return 'gas-mezcla';
    if (valor.includes('OXIGENO')) return 'gas-oxigeno';
    if (valor.includes('ACETILENO')) return 'gas-acetileno';
    if (valor.includes('ARGON')) return 'gas-argon';
    if (valor.includes('NITROGENO')) return 'gas-nitrogeno';
    if (valor.includes('DIOXIDO') || valor.includes('CO2')) return 'gas-co2';

    return '';
  }

  // =====================================================
  //     ESCÁNER (el mismo que usa la pantalla de Ingreso)
  // =====================================================

  async abrirEscaner() {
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
          this.serieBusqueda = codigoLeido.trim();
          this.cdr.detectChanges();
          await this.buscarCilindro();
        }
      }
    } catch (err: any) {
      this.mostrarToast('Error al escanear: ' + (err.message || err), 'danger');
    }
  }

 
}