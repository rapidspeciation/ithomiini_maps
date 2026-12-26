// The words of the host-plant photo viewer, in the guide's two languages.
export const LIGHTBOX_TEXT = {
  en: {
    photos: name => `Photos of ${name}`, close: 'Close photos', previous: 'Previous photo', next: 'Next photo',
    counter: (i, n) => `Photo ${i} of ${n}`, loaded: n => `${n} loaded`, more: n => `+${n} more`, loading: 'Loading photos',
    zoomIn: 'Zoom in', zoomOut: 'Zoom out', reset: 'Reset', field: 'Field photo', herbarium: 'Herbarium sheet', other: 'Photo',
    by: 'Photo by', rights: 'Rights', collection: 'Collection', country: 'Country', date: 'Date', license: 'License',
    safe: 'Commercial use allowed', nonCommercial: 'Non-commercial use only', record: 'Open the record',
    needsConnection: 'This photo needs a connection.', failed: 'This photo did not load.', savedOnly: 'Offline: showing the photo saved on this device.',
    goTo: (i, kind) => `Photo ${i}, ${kind}`, empty: 'No photos of this plant yet.',
  },
  es: {
    photos: name => `Fotos de ${name}`, close: 'Cerrar fotos', previous: 'Foto anterior', next: 'Foto siguiente',
    counter: (i, n) => `Foto ${i} de ${n}`, loaded: n => `${n} cargadas`, more: n => `+${n} más`, loading: 'Cargando fotos',
    zoomIn: 'Acercar', zoomOut: 'Alejar', reset: 'Restablecer', field: 'Foto de campo', herbarium: 'Muestra de herbario', other: 'Foto',
    by: 'Foto de', rights: 'Derechos', collection: 'Colección', country: 'País', date: 'Fecha', license: 'Licencia',
    safe: 'Uso comercial permitido', nonCommercial: 'Solo uso no comercial', record: 'Abrir el registro',
    needsConnection: 'Esta foto necesita conexión.', failed: 'Esta foto no se cargó.', savedOnly: 'Sin conexión: se muestra la foto guardada en este dispositivo.',
    goTo: (i, kind) => `Foto ${i}, ${kind}`, empty: 'Aún no hay fotos de esta planta.',
  },
}
