import { Component, OnInit, CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  ToastController, AlertController,
  IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent,
  IonButton, IonIcon, IonSelect, IonSelectOption, IonCheckbox, IonInput
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  checkmark, checkmarkCircle, searchOutline, qrCodeOutline, addCircleOutline,
  trashOutline, carOutline, navigateOutline, locationOutline, warningOutline,
  flagOutline, playOutline, checkmarkDoneCircleOutline, addOutline
} from 'ionicons/icons';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
// Ajusta esta ruta si tu environment está en otro lugar
import { environment } from '../../environments/environment';

interface CilindroCarga {
  id?: string;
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
}

type EstadoTransporte =
  | 'PENDIENTE'
  | 'CARGADO'
  | 'EN_RUTA'
  | 'DESPERFECTO'
  | 'EN_VERIFICACION'
  | 'COMPLETADO';

@Component({
  selector: 'app-recojo-proveedor',
  templateUrl: './recojo-proveedor.html',
  styleUrls: ['./recojo-proveedor.scss'],
  standalone: true,
  imports: [
    CommonModule, FormsModule,
    IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent,
    IonButton, IonIcon, IonSelect, IonSelectOption, IonCheckbox, IonInput
  ],
  schemas: [CUSTOM_ELEMENTS_SCHEMA]
})
export class RecojoProveedorPage implements OnInit {
  // Si ya tienes un servicio de Supabase en tu proyecto, reemplaza esta línea por tu servicio
  private supabase: SupabaseClient = createClient(
    environment.supabaseUrl,
    environment.supabaseKey
  );

  razonSocial = 'ELECTRAMETAL NORPERÚ S.A.C.';
  rucEmpresa = '20536193805';

  listaProveedores: any[] = [];
  listaAlmacenes: any[] = [];
  cargandoDatos = false;
  buscando = false;

  // Pueden ser texto o número según el tipo de `id` en Supabase
  proveedorSeleccionadoId: string | number = '';
  almacenDestinoId: string | number = '';

  condicionesEnvio = { llenado: true, ph: false, cambioValvula: false };

  serieBusqueda: string = '';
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
    private alertCtrl: AlertController
  ) {
    addIcons({
      checkmark, checkmarkCircle, searchOutline, qrCodeOutline, addCircleOutline,
      trashOutline, carOutline, navigateOutline, locationOutline, warningOutline,
      flagOutline, playOutline, checkmarkDoneCircleOutline, addOutline
    });
  }

  ngOnInit() {
    this.cargarDatosIniciales();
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
    } catch (e) {
      console.error(e);
      this.mostrarToast('Error al buscar el cilindro.', 'danger');
    } finally {
      this.buscando = false;
    }
  }

  /**
   * Determina de quién es el cilindro usando la tabla `cilindros`:
   * - cliente_id con valor  -> CLIENTE (nombre y RUC/DNI desde la tabla `clientes`)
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

  agregarAListaCarga() {
    if (!this.cilindroActual) return;

    if (this.estadoRecogido === 'VACIO' && !this.motivoVacio) {
      this.mostrarToast('Seleccione el motivo por el cual está vacío.', 'warning');
      return;
    }
    if (this.listaCilindrosCargados.some(c => c.numero_serie === this.cilindroActual.numero_serie)) {
      this.mostrarToast('Este cilindro ya está en la lista.', 'warning');
      return;
    }

    this.listaCilindrosCargados.push({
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
  }

  eliminarDeLista(index: number) {
    if (this.registroBloqueado) return;
    this.listaCilindrosCargados.splice(index, 1);
  }

  // ───────────── 2. Transporte ─────────────

  confirmarCargaVehiculo() {
    this.estadoTransporte = 'CARGADO';
    this.cilindroActual = null;
    this.registrarEventoBitacora(
      `Cargados en movilidad ${this.listaCilindrosCargados.length} cilindros ` +
      `(${this.totalLlenos} llenos, ${this.totalVacios} vacíos) de ${this.nombreProveedor}. ` +
      `Condiciones del envío: ${this.textoCondiciones}.`
    );
    this.mostrarToast('Carga informada en el sistema.', 'success');
  }

  iniciarTraslado() {
    this.estadoTransporte = 'EN_RUTA';
    this.registrarEventoBitacora(
      `Vehículo en movimiento, en ruta hacia: ${this.nombreAlmacen || 'almacén destino'}.`
    );
    this.mostrarToast('Traslado iniciado. Estado: En Ruta.', 'primary');
  }

  registrarPuntoControl() {
    if (!this.ubicacionActualTexto.trim()) {
      this.mostrarToast('Ingrese su ubicación actual.', 'warning');
      return;
    }
    this.registrarEventoBitacora(`Ubicación reportada: ${this.ubicacionActualTexto.trim()}`);
    this.ubicacionActualTexto = '';
    this.mostrarToast('Ubicación registrada.');
  }

  async reportarDesperfecto() {
    const alert = await this.alertCtrl.create({
      header: 'Reportar Desperfecto',
      message: 'Indique el lugar donde se encuentra y el detalle de la falla:',
      inputs: [
        { name: 'lugar', type: 'text', placeholder: 'Lugar. Ej. Km 45 Panamericana Norte' },
        { name: 'detalle', type: 'textarea', placeholder: 'Detalle de la falla' }
      ],
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        {
          text: 'Reportar',
          handler: (data: any) => {
            const lugar = data.lugar?.trim();
            const detalle = data.detalle?.trim();
            if (!lugar || !detalle) {
              this.mostrarToast('Indique el lugar y el detalle.', 'warning');
              return false;
            }
            this.estadoTransporte = 'DESPERFECTO';
            this.registrarEventoBitacora(`ALERTA DESPERFECTO en ${lugar}: ${detalle}`, true);
            this.mostrarToast('Desperfecto reportado.', 'danger');
            return true;
          }
        }
      ]
    });
    await alert.present();
  }

  reanudarTraslado() {
    this.estadoTransporte = 'EN_RUTA';
    this.registrarEventoBitacora(
      `Desperfecto resuelto. Se reanuda el traslado hacia: ${this.nombreAlmacen || 'almacén destino'}.`
    );
    this.mostrarToast('Traslado reanudado.', 'primary');
  }

  confirmarLlegada() {
    this.estadoTransporte = 'EN_VERIFICACION';
    this.registrarEventoBitacora(
      `La movilidad llegó a ${this.nombreAlmacen || 'almacén destino'}. Inicia verificación de cilindros.`
    );
    this.mostrarToast('Verifique cada cilindro.', 'primary');
  }

  verificarTodos() {
    this.listaCilindrosCargados.forEach(c => (c.verificado = true));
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
            // TODO: guardar el ingreso de cada cilindro (cambiar almacén / estado) en Supabase
            this.estadoTransporte = 'COMPLETADO';
            this.registrarEventoBitacora(
              `Ingreso registrado en ${this.nombreAlmacen}: ${this.totalLlenos} llenos y ${this.totalVacios} vacíos.`
            );
            this.mostrarToast('¡Cilindros ingresados al almacén!', 'success');
          }
        }
      ]
    });
    await alert.present();
  }

  nuevoRecojo() {
    this.proveedorSeleccionadoId = '';
    this.almacenDestinoId = '';
    this.condicionesEnvio = { llenado: true, ph: false, cambioValvula: false };
    this.serieBusqueda = '';
    this.cilindroActual = null;
    this.estadoRecogido = 'LLENO';
    this.motivoVacio = '';
    this.listaCilindrosCargados = [];
    this.estadoTransporte = 'PENDIENTE';
    this.ubicacionActualTexto = '';
    this.bitacoraRuta = [];
  }

  private registrarEventoBitacora(mensaje: string, esDesperfecto = false) {
    this.bitacoraRuta.unshift({ hora: new Date(), mensaje, esDesperfecto });
  }

  obtenerEtiquetaTransporte(): string {
    const e: Record<string, string> = {
      PENDIENTE: 'Registrando cilindros en proveedor',
      CARGADO: 'Cargado en movilidad',
      EN_RUTA: 'En movimiento / En ruta',
      DESPERFECTO: 'Detenido por desperfecto',
      EN_VERIFICACION: 'En almacén, verificando cilindros',
      COMPLETADO: 'Ingresado en almacén'
    };
    return e[this.estadoTransporte] || this.estadoTransporte;
  }

  private async mostrarToast(message: string, color: string = 'dark') {
    const toast = await this.toastCtrl.create({ message, duration: 2500, color, position: 'bottom' });
    await toast.present();
  }
}