<!-- Borrador: lo revisa el propietario antes de publicarlo; no es asesoramiento legal. -->

# Política de privacidad de NexumAI Studio

Versión 2026-12-16

Esta política cubre el servicio de inicio de sesión y sincronización que usa la aplicación de escritorio de NexumAI Studio. NexumAI Studio se ejecuta en tu ordenador; el servicio solo existe para que puedas iniciar sesión y sincronizar tus dispositivos.

## Quién gestiona el servicio

El proyecto NexumAI Studio. Para contactarnos, abre una incidencia en el repositorio: [https://github.com/lgiucleab/Nexum](https://github.com/lgiucleab/Nexum)

## Qué guarda el servidor

- Tu nombre, tu correo electrónico y la URL de tu foto de perfil, tal como los da GitHub o Google al iniciar sesión, o el correo que escribes para entrar con un código.
- Registros de inicio de sesión y tokens.
- Datos de sincronización cifrados. Se cifran en tu ordenador y el servidor no puede leerlos.
- Las claves públicas de tus dispositivos y las solicitudes de emparejamiento.
- Conexiones de retransmisión para el control desde el móvil. Pasan mensajes entre tu ordenador y tu móvil sin guardarlos.
- Si te suscribes a Studio Pro: el estado de tu suscripción, su precio y sus fechas de renovación o fin. Los datos de tarjeta y de facturación se quedan en Stripe.

## Qué nunca sale de tu ordenador

- Tus inicios de sesión y credenciales de las CLI (Claude Code, Codex, Gemini, OpenCode). Iniciar sesión en ellas lo hace siempre la CLI oficial en tu ordenador.
- Las mitades privadas de tus claves.

## Dónde se ejecuta

En Cloudflare: Workers, D1 y Durable Objects. Los códigos de acceso se envían por correo a través de Resend, que recibe tu dirección y el código. Studio Pro se vende a través de Stripe, el vendedor oficial (merchant of record, con Stripe Managed Payments): gestiona el pago, tus datos de pago, los impuestos y las facturas según su propia política de privacidad, y recibe tu correo y el identificador aleatorio de tu cuenta para vincular la suscripción a ella.

## Cuánto tiempo se guardan los datos

Tus datos se guardan hasta que elimines tu cuenta. Cerrar sesión no elimina la cuenta. Tras eliminarla, solo queda una marca: el identificador aleatorio de la cuenta y la hora de eliminación. Se conserva para que tus otros ordenadores no puedan volver a escribir en la cuenta eliminada. Otras dos cosas pueden quedar durante poco tiempo: los registros de verificación del inicio de sesión, que caducan en pocos minutos, y los canales de retransmisión del control desde el móvil de tus otros ordenadores, hasta que se desactive el control desde el móvil en cada uno de ellos.

## Cómo eliminarlo todo

En la aplicación, ve a Ajustes → Perfil → Eliminar cuenta. Esto cancela una suscripción activa a Studio Pro y borra del servidor tu inicio de sesión, el estado de tu suscripción, tus datos sincronizados cifrados y tus dispositivos y móviles emparejados. Stripe conserva sus propios registros de pagos anteriores, como exige la ley. Todo lo que hay en tus ordenadores, y tus inicios de sesión en las CLI, se queda donde está.

## Qué no hace nunca NexumAI Studio

- Ni anuncios.
- Ni venta de datos.
- Ni analítica.

## Cambios

Los cambios de esta política se publican como versiones con fecha en el repositorio.
