import { Injectable } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import * as XLSX from 'xlsx';

/** Cualquier objeto jsPDF (o similar) que pueda devolver un Blob */
interface PdfLike {
  output(type: 'blob'): Blob;
}

@Injectable({ providedIn: 'root' })
export class ExportadorArchivosService {
  private get esNativo(): boolean {
    return Capacitor.isNativePlatform();
  }

  /** Descargar / compartir un PDF (jsPDF) */
  async exportarPdf(doc: PdfLike, nombre: string): Promise<void> {
    await this.exportarBlob(doc.output('blob'), this.nombreConExt(nombre, 'pdf'), 'application/pdf');
  }

  /** Descargar / compartir un Excel (libro de SheetJS) */
  async exportarExcel(libro: XLSX.WorkBook, nombre: string): Promise<void> {
    const archivo = this.nombreConExt(nombre, 'xlsx');
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

    if (this.esNativo) {
      const base64 = XLSX.write(libro, { bookType: 'xlsx', type: 'base64' });
      await this.guardarYCompartir(base64, archivo);
    } else {
      const arreglo = XLSX.write(libro, { bookType: 'xlsx', type: 'array' });
      this.descargarWeb(new Blob([arreglo], { type: mime }), archivo);
    }
  }

  /** Imprimir un PDF. En PC abre el diálogo de impresión; en el celular abre el menú para compartir/imprimir */
  async imprimirPdf(doc: PdfLike, nombre = 'documento'): Promise<void> {
    const blob = doc.output('blob');

    if (this.esNativo) {
      // En el APK no existe window.print(): se comparte el PDF y desde ahí se imprime o se abre
      await this.guardarYCompartir(await this.blobABase64(blob), this.nombreConExt(nombre, 'pdf'));
      return;
    }

    const url = URL.createObjectURL(blob);
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    iframe.src = url;
    document.body.appendChild(iframe);
    iframe.onload = () => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      setTimeout(() => {
        document.body.removeChild(iframe);
        URL.revokeObjectURL(url);
      }, 60000);
    };
  }

  /** Ver el PDF antes de descargar. En PC abre una pestaña; en el celular abre el visor/menú del sistema */
  async verPdf(doc: PdfLike, nombre = 'documento'): Promise<void> {
    const blob = doc.output('blob');

    if (this.esNativo) {
      await this.guardarYCompartir(await this.blobABase64(blob), this.nombreConExt(nombre, 'pdf'));
    } else {
      window.open(URL.createObjectURL(blob), '_blank');
    }
  }

  /** Cualquier otro archivo (csv, txt, imagen, etc.) */
  async exportarBlob(blob: Blob, nombre: string, _mime?: string): Promise<void> {
    if (this.esNativo) {
      await this.guardarYCompartir(await this.blobABase64(blob), nombre);
    } else {
      this.descargarWeb(blob, nombre);
    }
  }

  // ---------- internos ----------

  private async guardarYCompartir(base64: string, nombre: string): Promise<void> {
    const archivo = await Filesystem.writeFile({
      path: nombre,
      data: base64,
      directory: Directory.Cache,
    });

    await Share.share({
      title: nombre,
      dialogTitle: 'Guardar, imprimir o enviar',
      url: archivo.uri,
    });
  }

  private descargarWeb(blob: Blob, nombre: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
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