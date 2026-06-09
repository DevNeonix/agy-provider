# agy-provider

Este es un plugin para **OpenCode** que sirve como alternativa nativa e integrada a **antigravity-cli** o **gemini-cli**. 

Permite que OpenCode se comunique directamente con la API de Antigravity (y acceda a modelos como Gemini, Claude y GPT-OSS gratis mediante tu cuenta de Google) sin necesidad de ejecutar herramientas CLI externas o proxies manuales en segundo plano.

---

## ¿Por qué usar este plugin?

- **Alternativa integrada:** Reemplaza el uso de proxies externos como `antigravity-cli` o `gemini-cli` para OpenCode.
- **Autenticación nativa:** Realiza el flujo OAuth 2.0 con Google/Antigravity directamente desde la interfaz o el arranque de OpenCode.
- **Gestión automática de tokens:** Refresca el token OAuth de forma transparente antes de que expire.
- **Traducción al vuelo:** Levanta un proxy local temporal que traduce el formato de `@ai-sdk/google` al protocolo interno `v1internal` de Antigravity.

---

## Requisitos

- [OpenCode](https://opencode.ai) instalado.
- [Node.js](https://nodejs.org) 20+.
- [pnpm](https://pnpm.io) (`npm i -g pnpm`).
- Una cuenta de Google con acceso activo a [Antigravity](https://antigravity.ai).

---

## Instalación y Configuración

### 1. Clonar el repositorio

```bash
git clone https://github.com/DevNeonix/agy-provider.git
cd agy-provider
```

### 2. Instalar dependencias y compilar el proyecto

```bash
pnpm install
pnpm build
```

### 3. Registrar el plugin en OpenCode

Agrega la ruta absoluta del archivo compilado `dist/index.js` a tu archivo de configuración de OpenCode en `~/.config/opencode/opencode.json` (créalo si no existe):

```json
{
  "plugins": [
    "/ruta/absoluta/a/agy-provider/dist/index.js"
  ]
}
```

> **Nota:** Asegúrate de reemplazar `/ruta/absoluta/a/...` con la ubicación real donde clonaste el repositorio en tu máquina (por ejemplo, `/Users/usuario/agy-provider/dist/index.js`).

### 4. Iniciar OpenCode y autenticarse

Ejecuta OpenCode en tu terminal:

```bash
opencode
```

Al detectar el plugin por primera vez, OpenCode te guiará para realizar el inicio de sesión:
1. Selecciona **Antigravity** como proveedor.
2. Haz clic en **Sign in with Google (Antigravity)**.
3. Se abrirá tu navegador web habitual. Inicia sesión con la cuenta de Google vinculada a tu cuenta de Antigravity.
4. Tras confirmar la autenticación, el navegador mostrará un mensaje de éxito y el token se guardará de forma automática en tu almacenamiento local de OpenCode.

---

## Modelos Soportados

El plugin expone los modelos de Antigravity mapeados a la API de Gemini:

| Identificador del Modelo | Nombre del Modelo | Límite de Contexto |
|---|---|---|
| `gemini-3.5-flash-low` | Gemini 3.5 Flash (Low) | 1M tokens |
| `gemini-3-flash` | Gemini 3.5 Flash (Medium) | 1M tokens |
| `gemini-3.5-flash-high` | Gemini 3.5 Flash (High) | 1M tokens |
| `gemini-3.1-pro-low` | Gemini 3.1 Pro (Low) | 2M tokens |
| `claude-sonnet-4-6` | Claude Sonnet 4.6 (Thinking) | 200K tokens |
| `claude-opus-4-6-thinking` | Claude Opus 4.6 (Thinking) | 200K tokens |
| `gpt-oss-120b-medium` | GPT-OSS 120B (Medium) | 128K tokens |

---

## Uso

Una vez configurado y autenticado, puedes llamar a OpenCode usando cualquiera de los modelos listados:

```bash
# Iniciar OpenCode usando Gemini 3.5 Flash (Low)
opencode --model agy/gemini-3.5-flash-low
```

---

## Arquitectura y Funcionamiento

A diferencia del uso de `antigravity-cli` o `gemini-cli` que actúan como ejecutables globales/demonios, este plugin se carga dentro del propio ciclo de vida de OpenCode:

```
[OpenCode] ──(Carga Plugin)──> [Proxy Local en Puerto Aleatorio]
    │                                 │
    ├──> [@ai-sdk/google] ────────────┤ (Llamadas estándar Gemini)
    │                                 ▼
    │                           [Traductor a v1internal]
    │                                 ▼
    └─────────────────────────> [API de Antigravity]
```

1. **Ciclo de vida integrado:** OpenCode carga el plugin y este levanta un servidor HTTP local en un puerto dinámico libre.
2. **Compatibilidad:** Cuando realizas una consulta, `@ai-sdk/google` envía peticiones de Gemini hacia el proxy local.
3. **Traducción y Sanitización:** El proxy intercepta la petición, sanitiza los esquemas de herramientas, remueve parámetros incompatibles y formatea el cuerpo como una petición `CAGenerateContentRequest`.
4. **Seguridad y Headers:** Firma las peticiones usando las cabeceras requeridas (`User-Agent`, `Client-Metadata`, etc.) y el token del usuario final.

---

## Actualización

Si hay cambios en el plugin, puedes actualizarlo de la siguiente manera:

```bash
git pull
pnpm build
```

