import { Injectable } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Browser } from '@capacitor/browser';
import * as XLSX from 'xlsx';

/** Cualquier objeto jsPDF (o similar) que pueda devolver un Blob */
interface PdfLike {
  output(type: 'blob'): Blob;
}

/**
 * Servicio único para descargar, imprimir, ver y compartir archivos en TODA la app.
 *
 * - Laptop / navegador: descarga normal, imprime con el diálogo del navegador, abre pestañas.
 * - Celular (APK): el WebView de Android no soporta jsPDF.save(), <a download>, window.open(blob)
 *   ni navigator.share con archivos. Aquí se guarda el archivo en caché y se abre el menú
 *   "Compartir" de Android (guardar, abrir con el visor de PDF, imprimir, WhatsApp, correo...).
 *
 * Uso:
 *   constructor(private exportador: ExportadorArchivosService) {}
 *   await this.exportador.exportarPdf(doc, 'comprobante');          // descargar
 *   await this.exportador.imprimirPdf(doc, 'comprobante');          // imprimir
 *   await this.exportador.compartirPdf(doc, 'comprobante', 'texto'); // WhatsApp, correo...
 *   await this.exportador.exportarExcel(libro, 'reporte');          // Excel (SheetJS)
 *   await this.exportador.exportarTexto(csv, 'reporte.csv');        // CSV / TXT
 *   await this.exportador.enviarWhatsapp('51999999999', 'Hola');
 *   await this.exportador.abrirEnlace('mailto:correo@dominio.com');
 */
@Injectable({ providedIn: 'root' })
export class ExportadorArchivosService {

  /** true cuando la app corre como APK (no en el navegador). */
  get esCelular(): boolean {
    return Capacitor.isNativePlatform();
  }

  // ===================== PDF =====================

  /** Descargar / compartir un PDF (jsPDF o Blob). */
  async exportarPdf(doc: PdfLike | Blob, nombre: string): Promise<void> {
    await this.exportarBlob(this.blobDe(doc), this.nombreConExt(nombre, 'pdf'), 'application/pdf');
  }

  /** Imprimir un PDF. En PC abre el diálogo de impresión; en el celular abre el menú para compartir/imprimir. */
  async imprimirPdf(doc: PdfLike | Blob, nombre = 'documento'): Promise<void> {
    const blob = this.blobDe(doc);

    if (this.esCelular) {
      // En el APK no existe window.print(): se comparte el PDF y desde ahí se imprime o se abre
      await this.guardarYCompartir(await this.blobABase64(blob), this.nombreConExt(nombre, 'pdf'));
      return;
    }

    // Iframe oculto (no lo bloquea el bloqueador de ventanas emergentes)
    const url = URL.createObjectURL(blob);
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
    setTimeout(() => {
      iframe.remove();
      URL.revokeObjectURL(url);
    }, 120000);
  }

  /** Ver el PDF antes de descargar. En PC abre una pestaña; en el celular abre el visor/menú del sistema. */
  async verPdf(doc: PdfLike | Blob, nombre = 'documento'): Promise<void> {
    const blob = this.blobDe(doc);

    if (this.esCelular) {
      await this.guardarYCompartir(await this.blobABase64(blob), this.nombreConExt(nombre, 'pdf'));
    } else {
      window.open(URL.createObjectURL(blob), '_blank');
    }
  }

  /**
   * Compartir un PDF (WhatsApp, correo, Telegram...).
   * Devuelve 'descargado' si el dispositivo no permite compartir y se bajó el archivo.
   */
  async compartirPdf(doc: PdfLike | Blob, nombre: string, texto = ''): Promise<'compartido' | 'descargado'> {
    const blob = this.blobDe(doc);
    const archivo = this.nombreConExt(nombre, 'pdf');

    if (this.esCelular) {
      await this.guardarYCompartir(await this.blobABase64(blob), archivo, undefined, texto);
      return 'compartido';
    }

    const file = new File([blob], archivo, { type: 'application/pdf' });
    const nav: any = navigator;
    try {
      if (nav.canShare && nav.canShare({ files: [file] })) {
        await nav.share({ files: [file], title: archivo, text: texto });
        return 'compartido';
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return 'compartido';   // cerró el menú
      console.error('Error al compartir:', e);
    }
    this.descargarWeb(blob, archivo);
    return 'descargado';
  }

  // ===================== EXCEL / CSV / OTROS =====================

  /** Descargar / compartir un Excel (libro de SheetJS). */
  async exportarExcel(libro: XLSX.WorkBook, nombre: string): Promise<void> {
    const archivo = this.nombreConExt(nombre, 'xlsx');
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

    if (this.esCelular) {
      const base64 = XLSX.write(libro, { bookType: 'xlsx', type: 'base64' });
      await this.guardarYCompartir(base64, archivo);
    } else {
      const arreglo = XLSX.write(libro, { bookType: 'xlsx', type: 'array' });
      this.descargarWeb(new Blob([arreglo], { type: mime }), archivo);
    }
  }

  /** Descargar un archivo de texto (CSV, TXT...). El nombre debe traer su extensión. */
  async exportarTexto(texto: string, nombre: string, mime = 'text/csv;charset=utf-8;'): Promise<void> {
    const archivo = nombre.replace(/[\\/:*?"<>|]/g, '_');
    if (this.esCelular) {
      await this.guardarYCompartir(texto, archivo, Encoding.UTF8);
    } else {
      this.descargarWeb(new Blob([texto], { type: mime }), archivo);
    }
  }

  /** Cualquier otro archivo (csv, txt, imagen, etc.). */
  async exportarBlob(blob: Blob, nombre: string, _mime?: string): Promise<void> {
    if (this.esCelular) {
      await this.guardarYCompartir(await this.blobABase64(blob), nombre);
    } else {
      this.descargarWeb(blob, nombre);
    }
  }

  // ===================== ENLACES (WhatsApp / correo) =====================

  /** Abre un enlace: https (WhatsApp, web) o mailto. Funciona en laptop y en celular. */
  async abrirEnlace(url: string): Promise<void> {
    if (!this.esCelular) {
      window.open(url, '_blank');
      return;
    }
    if (/^mailto:/i.test(url)) {
      window.location.href = url;          // Android abre la app de correo
      return;
    }
    await Browser.open({ url });           // wa.me abre WhatsApp
  }

  /** Abre WhatsApp con el mensaje listo. Sin teléfono, WhatsApp deja elegir el contacto. */
  async enviarWhatsapp(telefono: string | null | undefined, mensaje: string): Promise<void> {
    const t = String(telefono || '').replace(/\D/g, '');
    const texto = encodeURIComponent(mensaje);
    await this.abrirEnlace(t ? `https://wa.me/${t}?text=${texto}` : `https://wa.me/?text=${texto}`);
  }

  // ===================== INTERNOS =====================

  /** Guarda en caché y abre el menú de Android. `data` es base64, o texto si se pasa `encoding`. */
  private async guardarYCompartir(data: string, nombre: string, encoding?: Encoding, texto?: string): Promise<void> {
    try {
      const archivo = await Filesystem.writeFile({
        path: nombre,
        data,
        directory: Directory.Cache,
        ...(encoding ? { encoding } : {})
      });

      await Share.share({
        title: nombre,
        dialogTitle: 'Guardar, imprimir o enviar',
        url: archivo.uri,
        ...(texto ? { text: texto } : {})
      });
    } catch (e: any) {
      // Si la persona cierra el menú de compartir, no es un error
      if (!/cancel/i.test(String(e?.message || e))) {
        console.error('No se pudo generar el archivo', e);
        alert('No se pudo generar el archivo. Intenta de nuevo.');
      }
    }
  }

  private blobDe(doc: PdfLike | Blob): Blob {
    return doc instanceof Blob ? doc : doc.output('blob');
  }

  private descargarWeb(blob: Blob, nombre: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  }

  private blobABase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const lector = new FileReader();
      lector.onloadend = () => resolve((lector.result as string).split(',')[1]);
      lector.onerror = reject;
      lector.readAsDataURL(blob);
    });
  }

  private nombreConExt(nombre: string, ext: string): string {
    const limpio = nombre.replace(/[\\/:*?"<>|]/g, '_').replace(new RegExp(`\\.${ext}$`, 'i'), '');
    return `${limpio}.${ext}`;
  }
}