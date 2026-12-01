<p align="center"><img src="assets/social-preview.png" alt="gentle-canvas-tailscale: abre el canvas de diseño de Gentle Shell desde tu tailnet"></p>

<p align="center"><a href="README.md">English</a> · <b>Español</b></p>

# gentle-canvas-tailscale

Abre el **canvas de diseño** de [Gentle Shell](https://gentlemanprogramming.com/gentle-hub/) (`gentle_design` / `/gentle:design`) desde tu teléfono, tablet u otra laptop, **solo dentro de tu tailnet de Tailscale**.

> **Solución provisoria.** Hoy el canvas solo acepta solicitudes desde loopback. Cuando Gentle Shell soporte el acceso remoto al canvas de forma nativa, desinstala esta extensión.

## Por qué hace falta

El canvas escucha en `127.0.0.1` con un puerto y un token de URL aleatorios en cada inicio, y rechaza toda solicitud cuyo `Host` u `Origin` no sea su propio origen loopback. Apuntar `tailscale serve` directamente a él falla por dos motivos: el puerto cambia y el canvas responde `421 misdirected` / `403 forbidden`.

Esta extensión ejecuta un pequeño proxy en loopback que:

1. **Registra cada canvas por su token.** Las sesiones de GSH del mismo usuario comparten un puerto. Cada una registra la URL local de su propio canvas cuando abrís un diseño.
2. **Habla el idioma del canvas.** Reescribe `Host` y `Origin` al origen loopback del canvas, elimina `Referer` y agrega tu origen de la tailnet a los `frame-ancestors` de los artboards, para que funcionen los artboards, los comentarios y las actualizaciones en vivo (SSE).

El token sigue siendo obligatorio: alguien en tu tailnet sin la URL vigente recibe `502`.

## Instalación

```bash
pi install git:github.com/BlazzzPlay/gentle-canvas-tailscale
```

Requisitos: Pi con Gentle Shell (gentle-design), Node.js 22+, Linux y Tailscale en la máquina donde corre Pi.

## Configuración inicial (una sola vez)

Asigna un puerto HTTPS de la tailnet al proxy (por defecto `34316`):

```bash
tailscale serve --bg --https=8450 http://127.0.0.1:34316
```

`/canvas:tailscale` muestra exactamente este comando si falta la asignación.

## Uso

```text
/canvas:tailscale          inicia el proxy (igual que: /canvas:tailscale start)
/canvas:tailscale status   muestra el estado del proxy y la URL actual de la tailnet
/canvas:tailscale stop     desconecta solo esta sesión
/canvas:tailscale qr       muestra un QR local para el teléfono
```

Las direcciones se muestran completas en líneas separadas. Si la terminal ajusta la URL al ancho, usá `/canvas:tailscale qr` y escaneá desde un dispositivo conectado a tu tailnet. El QR requiere `qrencode` local; no se envía la URL a un servicio externo. Si el QR no entra, ensanchá la terminal.

Luego abre un diseño (`gentle_design open` o `/gentle:design`). La extensión inicia el proxy si todavía no está corriendo e informa ambas direcciones a la vez: `/gentle:design` las muestra en pantalla y `gentle_design open` las agrega al resultado de la herramienta para que el agente te las pase. Por ejemplo:

```text
Canvas local: http://127.0.0.1:<port>/<token>/d/<design>/
Canvas on your tailnet: https://my-box.my-tailnet.ts.net:8450/<token>/d/<design>/
```

`/gentle:design` comparte su URL solo a través de su aviso en pantalla, así que la extensión observa los avisos que muestra Pi (lee `Design canvas: <loopback url>` y deja pasar cada aviso sin cambios).

Podés abrir un proyecto en cada sesión y usar todos los enlaces al mismo tiempo. Cerrar la primera sesión no afecta a las demás. Cuando sale la última, el proxy se detiene; `tailscale serve` queda configurado. Si se reinicia un canvas, abrí el diseño de nuevo para registrar el token nuevo.

Si una versión anterior de la extensión ya ocupa el puerto, detenela en la sesión anterior antes de abrir un diseño con el proxy compartido. La extensión nunca le quita el puerto a otro proceso.

### Configuración

| Variable | Valor por defecto | Significado |
| --- | --- | --- |
| `GENTLE_CANVAS_TAILSCALE_PROXY_PORT` | `34316` | Puerto loopback del proxy (el destino de `tailscale serve`) |
| `GENTLE_CANVAS_TAILSCALE_PUBLIC_PORT` | `8450` | Puerto HTTPS de la tailnet sugerido en el comando de configuración |

El nombre de host de la tailnet se lee de `tailscale status --json`; el origen público es el que `tailscale serve` asigne al puerto del proxy.

## Seguridad

- **Solo tailnet.** El proxy omite a propósito la protección de mismo origen del canvas para tu tailnet. La extensión **se niega a iniciar** cuando `tailscale funnel` expone el proxy a internet (mediante cualquier entrada de serve, handler de ruta o reenvío TCP que llegue a él), y mientras corre vuelve a verificar cada 15 segundos y **detiene el proxy** si funnel se activa después. Nunca lo pongas detrás de funnel ni de ningún túnel público.
- Las rutas sin un token registrado no se reenvían. Si otra aplicación ocupa el puerto, la extensión no la usa ni la detiene.
- El proxy escucha solo en `127.0.0.1` y nunca cambia tu configuración de Tailscale; solo lee `tailscale status` y `tailscale serve status`.
- Cualquier persona en tu tailnet que tenga la URL vigente (con su token) puede ver y comentar tus diseños, igual que en tu propia máquina.

## Limitaciones

- La vista **Compare** del canvas incrusta tu app en ejecución desde `http://localhost:<port>`; los navegadores bloquean eso desde una página `https` de la tailnet.
- Solo Linux.

## Desarrollo

```bash
npm test   # node --test, sin dependencias
```

## Hecho con Gentle-AI

<div align="center">

<a href="https://github.com/Gentleman-Programming/gentle-ai">
  <img width="320" src="https://raw.githubusercontent.com/Gentleman-Programming/gentle-ai/main/docs/assets/brand/built-with-gentle-ai.png" alt="Built with Gentle-AI" />
</a>

</div>

## Licencia

[MIT](LICENSE) © 2026 Fabian Mendoza

Mantenimiento: [Versionado y criterios de publicación](VERSIONING.md).
