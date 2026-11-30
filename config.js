'use strict';

// Desarrollo local: conexión mediante el puerto 8080.
// Producción: proxy inverso de Vercel mediante /api.

window.DEBIO_API_BASE = ['127.0.0.1', 'localhost'].includes(location.hostname)
    ? `${location.protocol}//${location.hostname}:8080`
    : '/api';

window.DEBIO_FEATURES = Object.freeze({
    accountEditing: true,
    linking: true
});