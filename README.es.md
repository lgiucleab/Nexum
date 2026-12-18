# NexumAI Studio

[English](README.md)

NexumAI Studio es una aplicación de escritorio de código abierto para programar con varios clientes de IA y varias cuentas a la vez, desde una sola interfaz.

No habla con ningún proveedor de modelos por su cuenta. Lanza las CLI oficiales que ya tienes instaladas (Claude Code, Codex CLI, Gemini CLI, OpenCode) y las muestra como un chat o una terminal. Cada cuenta vive en su propia carpeta de configuración, así que dos cuentas pueden trabajar a la vez, en proyectos distintos o en el mismo (cada sesión tiene su propio git worktree).

> **Estado:** primera versión, 0.1.0. Ya incluye: la app principal (vistas de chat y terminal, varias cuentas a la vez, paneles divididos), un marketplace de plugins para cada proveedor, sincronización cifrada de extremo a extremo entre tus dispositivos, control desde el móvil, colas de mensajes para los límites de uso, equipos de agentes e instaladores que se actualizan solos. Consulta [docs/DESIGN.md](docs/DESIGN.md) y [docs/SPIKES.md](docs/SPIKES.md) (en inglés).

## Principios

1. Sin APIs de proveedores de IA ni claves de API de proveedores de IA. Solo las CLI oficiales. La única excepción es el endpoint de uso de cada proveedor, para mostrar tu uso y tus límites.
2. NexumAI Studio nunca lee, copia, mueve ni envía tus credenciales. El inicio de sesión lo hace siempre la CLI oficial, en la terminal integrada. Dos excepciones: para mostrar el uso y los límites, lee en memoria el token de sesión de una CLI y lo envía solo al endpoint de uso de ese proveedor; y el navegador integrado puede importar tus cookies de Chrome y guardar contraseñas, cifradas en disco y cifradas de extremo a extremo con claves poscuánticas al sincronizar.
3. El cambio de cuenta puede ser automático cuando se alcanza un límite.
4. macOS, Windows y Linux.
5. Interfaz en inglés y español.

## Instalar

Descarga el instalador para tu sistema desde la [página de versiones](https://github.com/lgiucleab/Nexum/releases/latest): `.dmg` para macOS, `.msi` o `.exe` para Windows, `.AppImage` o `.deb` para Linux. Después NexumAI Studio se actualiza solo: cuando sale una versión nueva, un aviso ofrece «Reiniciar para actualizar».

Las primeras versiones aún no están firmadas, así que la primera vez hace falta un paso más:

- **macOS:** clic derecho sobre NexumAI Studio en Aplicaciones, elige **Abrir** y luego **Abrir** otra vez.
- **Windows:** si SmartScreen dice «Windows protegió su PC», pulsa **Más información** y luego **Ejecutar de todas formas**.

En el primer arranque NexumAI Studio te pide iniciar sesión con GitHub o Google; el inicio de sesión termina en tu navegador. Los inicios de sesión de tus CLI de IA se quedan en tu equipo y nunca se sincronizan. Consulta la [política de privacidad](docs/PRIVACY.es.md).

## Compilar desde el código

Requisitos: [Rust](https://rustup.rs) (stable), [bun](https://bun.sh) y los [requisitos de Tauri 2](https://tauri.app/start/prerequisites/) de tu sistema.

```bash
bun install
bun run tauri dev
```

Comprobaciones:

```bash
bun run lint && bun run test
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

## Contribuir

Consulta [CONTRIBUTING.md](CONTRIBUTING.md) (en inglés). Para contribuir hay que firmar el [CLA](CLA.md).

## Licencia

[Functional Source License 1.1 con licencia futura Apache 2.0](LICENSE) (FSL-1.1-ALv2): puedes leer, usar, cambiar y compartir el código para todo salvo un producto que compita con NexumAI Studio, y cada versión pasa a Apache 2.0 dos años después de publicarse. Las versiones hasta la 0.2.0 siguen bajo AGPL-3.0.
