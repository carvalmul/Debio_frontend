# Debio social — frontend v7

Frontend independiente, HTML, CSS y JavaScript. Conserva los SVG originales, modo oscuro por defecto, favicon transparente negro, transiciones, tutorial y ajustes.

1. Instala primero el backend social, configura SMTP y ejecuta sus tests.
2. Sustituye los archivos del frontend anterior por los de este ZIP.
3. Arranca PostgreSQL, SMTP y Spring Boot (8080); abre `index.html` con Live Server (5500). No lo abras con doble clic. En producción, `config.js` espera un proxy de mismo origen también para `/amistades`, `/cuenta`, `/auth`, `/personas` y `/deudas`.
4. Crea una cuenta, verifica el código del correo, inicia sesión. Los usuarios antiguos pueden pulsar «Verificar mi cuenta» y solicitar código.
5. En Personas → Agregar amigo introduce el email de una cuenta verificada. Desde Notificaciones el destinatario acepta. Al aceptar se crean ambos contactos.
6. En Pagos → Registrar gasto selecciona una o varias personas. Inclúyete únicamente si también te corresponde parte del gasto. La vista previa cuadra al céntimo. Los amigos reciben propuestas de deuda que deben aceptar; después se aplica la compensación automática. Los contactos locales siguen siendo privados.
7. En Ajustes puedes cambiar el correo (código nuevo), nombre, contraseña o tema. El cambio de credenciales exige volver a iniciar sesión.

Pruebas realizadas: sintaxis de JavaScript y recorrido de interfaz mediante DOM Chromium con API simulada (registro, verificación, login, contactos, amistad, aceptación, reparto y solicitud de código para cambiar email). No se ha probado contra tu servidor real, SMTP ni PostgreSQL. La navegación a un sitio HTTP desde el entorno estaba bloqueada; las pruebas usaron HTML en memoria y fetch simulado.
