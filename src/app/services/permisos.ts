import { Injectable, inject } from '@angular/core';
import { AlertController } from '@ionic/angular';
import { createClient } from '@supabase/supabase-js';
import { environment } from '../../environments/environment';
import { SupabaseService } from './supabase';

/**
 * Permisos de la app. Aquí se define UNA sola vez quién puede eliminar
 * y cómo se pide la confirmación; todas las pantallas usan este servicio.
 *
 * Flujo de eliminación:
 *  1) Si el usuario con sesión es uno de los autorizados -> sigue directo.
 *  2) Si es otro usuario -> aparece un formulario de correo y contraseña de
 *     un usuario autorizado. Si son correctos, puede continuar.
 *  3) Primer formulario: "¿Estás seguro?" -> No / Sí.
 *  4) Segundo formulario: "Confirmar" -> Cancelar / Confirmar.
 */
@Injectable({ providedIn: 'root' })
export class PermisosService {

  private supabaseService = inject(SupabaseService);
  private alertCtrl = inject(AlertController);

  private readonly EMAILS_ELIMINAR: string[] = [
    'ruizericka78@gmail.com',
    'davidruizpolo.drp@gmail.com'   
  ].map(e => e.toLowerCase());

  private esAutorizado(email: string | null | undefined): boolean {
    return this.EMAILS_ELIMINAR.includes((email || '').trim().toLowerCase());
  }

  // ¿El usuario con sesión iniciada ya tiene permiso para eliminar?
  async puedeEliminar(): Promise<boolean> {
    const { data } = await this.supabaseService.supabase.auth.getUser();
    return this.esAutorizado(data?.user?.email);
  }

  /**
   * Flujo completo. Devuelve true solo si el usuario tiene permiso
   * (por su sesión o por credenciales de un autorizado) y confirmó dos veces.
   *
   * @param descripcion Qué se va a eliminar, p. ej. "el cilindro con serie 123"
   */
  async confirmarEliminacion(descripcion: string): Promise<boolean> {
    // 1) Permiso: sesión autorizada o credenciales de un autorizado
    if (!(await this.puedeEliminar())) {
      const autorizado = await this.pedirCredenciales();
      if (!autorizado) return false;
    }

    // 2) Primer formulario
    const primera = await this.preguntar(
      'Confirmar eliminación',
      `¿Estás seguro que quieres eliminar ${descripcion}?`,
      'No',
      'Sí'
    );
    if (!primera) return false;

    // 3) Segundo formulario
    return this.preguntar(
      'Confirmar',
      `Esta acción no se puede deshacer. ¿Confirmas que quieres eliminar ${descripcion}?`,
      'Cancelar',
      'Confirmar'
    );
  }

  // Formulario chiquito de correo y contraseña para quien no tiene permiso
  private async pedirCredenciales(): Promise<boolean> {
    const alert = await this.alertCtrl.create({
      header: 'Autorización requerida',
      message: 'Para eliminar, ingresa el correo y la contraseña de un usuario autorizado.',
      inputs: [
        { name: 'email', type: 'email', placeholder: 'Correo' },
        { name: 'password', type: 'password', placeholder: 'Contraseña' }
      ],
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Verificar', role: 'confirm' }
      ]
    });

    await alert.present();
    const { role, data } = await alert.onDidDismiss();
    if (role !== 'confirm') return false;

    const email = String(data?.values?.email || '').trim().toLowerCase();
    const password = String(data?.values?.password || '');

    const valido = await this.verificarCredenciales(email, password);

    if (!valido) {
      const error = await this.alertCtrl.create({
        header: 'Credenciales incorrectas',
        message: 'El correo o la contraseña no corresponden a un usuario autorizado. No se eliminó nada.',
        buttons: ['Aceptar']
      });
      await error.present();
    }

    return valido;
  }

  // Comprueba correo + contraseña con una conexión temporal a Supabase.
  // No toca la sesión del usuario que está usando la app.
  private async verificarCredenciales(email: string, password: string): Promise<boolean> {
    if (!email || !password || !this.esAutorizado(email)) return false;

    const temporal = createClient(environment.supabaseUrl, environment.supabaseKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: 'permisos-verificacion-temporal'
      }
    });

    try {
      const { data, error } = await temporal.auth.signInWithPassword({ email, password });
      if (error || !this.esAutorizado(data?.user?.email)) return false;

      // scope 'local': cierra solo esta conexión temporal, sin revocar las sesiones reales
      await temporal.auth.signOut({ scope: 'local' });
      return true;
    } catch {
      return false;
    }
  }

  // Muestra una alerta con dos botones y devuelve true si se tocó el segundo
  private async preguntar(header: string, message: string, textoCancelar: string, textoAceptar: string): Promise<boolean> {
    const alert = await this.alertCtrl.create({
      header,
      message,
      buttons: [
        { text: textoCancelar, role: 'cancel' },
        { text: textoAceptar, role: 'destructive' }
      ]
    });

    await alert.present();
    const { role } = await alert.onDidDismiss();
    return role === 'destructive';
  }
}