# 🚀 agy-provider

[![Node.js Version](https://img.shields.io/badge/node-%3E%3D20.0.0-blue.svg?style=flat-square&logo=node.js)](https://nodejs.org/)
[![pnpm](https://img.shields.io/badge/package%20manager-pnpm-ff69b4.svg?style=flat-square&logo=pnpm)](https://pnpm.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square)](LICENSE)
[![GitHub release](https://img.shields.io/github/v/release/DevNeonix/agy-provider?style=flat-square&color=success)](https://github.com/DevNeonix/agy-provider/releases)

Este es un plugin para **[OpenCode](https://opencode.ai)** diseñado como una **alternativa nativa e integrada** a proxies o CLI externos como `antigravity-cli` o `gemini-cli`. 

Permite que OpenCode se comunique de forma directa con la API privada de **Antigravity** (dando acceso gratuito a modelos como Gemini, Claude y GPT-OSS con tu cuenta de Google) de manera fluida, sin necesidad de mantener procesos demonio o proxies locales corriendo en segundo plano manualmente.

---

## 📌 Tabla de Contenidos
- [⚡ ¿Por qué usar este plugin?](#-por-qué-usar-este-plugin)
- [📋 Requisitos](#-requisitos)
- [🔧 Instalación y Configuración](#-instalación-y-configuración)
- [🤖 Modelos Soportados](#-modelos-soportados)
- [💡 Uso](#-uso)
- [⚙️ Arquitectura y Funcionamiento](#️-arquitectura-y-funcionamiento)
- [🔄 Actualización](#-actualización)
- [🚨 Solución de Problemas](#-solución-de-problemas)

---

## ⚡ ¿Por qué usar este plugin?

> [!TIP]
> Al integrarse directamente en el ciclo de vida de OpenCode, este plugin elimina la sobrecarga de dependencias externas en tu terminal de desarrollo.

* **Nativo y Transparente:** Cero scripts de shell en background. El proxy se levanta y detiene junto con OpenCode.
* **Autenticación Integrada:** Realiza el flujo completo de OAuth 2.0 (Google/Antigravity) desde la interfaz visual o al arrancar OpenCode.
* **Auto-refresh de Tokens:** Refresca de manera automática el token OAuth antes de que expire (con almacenamiento persistente seguro).
* **Sanitización de Esquemas:** Corrige inconsistencias de la API de Gemini (como en declaraciones de herramientas / schemas) al vuelo para evitar errores `INVALID_ARGUMENT`.

---

## 📋 Requisitos

* [x] **OpenCode CLI** instalado de forma global.
* [x] **Node.js** v20 o superior.
* [x] Gestor de paquetes **pnpm** (`npm i -g pnpm`).
* [x] Cuenta de Google con acceso activo al programa de **Antigravity**.

---

## 🔧 Instalación y Configuración

### 1️⃣ Clonar el repositorio
```bash
git clone https://github.com/DevNeonix/agy-provider.git
cd agy-provider
```

### 2️⃣ Instalar dependencias y compilar
```bash
pnpm install
pnpm build
```

### 3️⃣ Registrar el plugin en OpenCode

> [!IMPORTANT]
> Debes indicar la **ruta absoluta** del archivo compilado en el archivo de configuración `~/.config/opencode/opencode.json` (créalo si no existe).

Abre o edita tu configuración:
```json
{
  "plugins": [
    "/ruta/absoluta/a/agy-provider/dist/index.js"
  ]
}
```

> [!WARNING]
> Recuerda cambiar `/ruta/absoluta/a/...` por la ruta real donde clonaste el proyecto.
>
> *Ejemplo en macOS/Linux:* `/Users/mi-usuario/proyectos/agy-provider/dist/index.js`  
> *Ejemplo en Windows:* `C:/proyectos/agy-provider/dist/index.js`

### 4️⃣ Iniciar OpenCode y autenticarse
Ejecuta OpenCode normalmente:
```bash
opencode
```

La primera vez, el sistema detectará el nuevo proveedor:
1. Selecciona **Antigravity** como tu proveedor de IA.
2. Presiona en **Sign in with Google (Antigravity)**.
3. Se abrirá automáticamente una pestaña en tu navegador. Completa la autenticación con tu cuenta de Google habilitada.
4. Tras ver la pantalla de confirmación exitosa, ya puedes regresar a la terminal. El token de sesión se guardará automáticamente de forma encriptada/segura.

---

## 🤖 Modelos Soportados

El plugin intercepta las llamadas y expone los siguientes endpoints de Antigravity emulando la estructura de la API oficial de Gemini:

| Identificador del Modelo | Nombre en Interfaz | Límite de Contexto | Razonamiento (Thinking) |
| :--- | :--- | :---: | :---: |
| `gemini-3.5-flash-low` | Gemini 3.5 Flash (Low) | **1M** tokens | ✅ |
| `gemini-3-flash` | Gemini 3.5 Flash (Medium) | **1M** tokens | ✅ |
| `gemini-3.5-flash-high` | Gemini 3.5 Flash (High) | **1M** tokens | ✅ |
| `gemini-3.1-pro-low` | Gemini 3.1 Pro (Low) | **2M** tokens | ✅ |
| `claude-sonnet-4-6` | Claude Sonnet 4.6 (Thinking) | **200K** tokens | ✅ |
| `claude-opus-4-6-thinking` | Claude Opus 4.6 (Thinking) | **200K** tokens | ✅ |
| `gpt-oss-120b-medium` | GPT-OSS 120B (Medium) | **128K** tokens | ❌ |

---

## 💡 Uso

Puedes arrancar OpenCode y forzar el uso de uno de los modelos directamente desde tu consola:

```bash
# Iniciar usando Gemini 3.5 Flash (Low)
opencode --model agy/gemini-3.5-flash-low

# O simplemente inicia OpenCode y selecciona el modelo interactivamente
opencode
```

---

## ⚙️ Arquitectura y Funcionamiento

<details>
<summary><b>🔍 Haz clic para ver detalles técnicos de la arquitectura interna</b></summary>

El flujo interno del plugin funciona dentro del proceso de OpenCode sin demonios globales:

```
[OpenCode] ──(Carga Plugin)──> [Proxy Local en Puerto Aleatorio]
    │                                 │
    ├──> [@ai-sdk/google] ────────────┤ (Llamadas estándar Gemini)
    │                                 ▼
    │                           [Traductor a v1internal]
    │                                 ▼
    └─────────────────────────> [API de Antigravity]
```

1. **Gestión de Puertos:** Al arrancar, el plugin busca un puerto local libre de forma dinámica y levanta un servidor HTTP ligero sobre `127.0.0.1`.
2. **Puente Gemini/v1internal:** `@ai-sdk/google` (usado por OpenCode) intenta consumir los endpoints estándar de la API pública de Gemini. El proxy intercepta estas llamadas y las convierte al protocolo protobuf interno `/v1internal:generateContent` de Google Cloud Code.
3. **Firma e Identidad:** Inyecta las cabeceras requeridas (`User-Agent` de Antigravity CLI, metadatos del cliente, ID del proyecto Companion de Google Cloud) y firma la consulta usando el token OAuth dinámico obtenido en el flujo de inicio de sesión.
</details>

---

## 🔄 Actualización

Para obtener las últimas mejoras y nuevos modelos del plugin:

```bash
git pull
pnpm build
```

---

## 🚨 Solución de Problemas

<details>
<summary><b>OAuth callback: Puerto 51121 ocupado o error al abrir el navegador</b></summary>

El flujo de inicio de sesión requiere levantar un servidor temporal en el puerto `51121` de localhost para capturar el código de redirección de Google.
Si este puerto está en uso por otra aplicación, la autenticación fallará. Asegúrate de que no haya otro proceso escuchando en ese puerto:

```bash
# macOS / Linux
lsof -i :51121

# Si hay algún proceso, puedes cerrarlo e intentar de nuevo.
```
</details>

<details>
<summary><b>Error "Push cannot contain secrets" al contribuir en Git</b></summary>

Este plugin integra el `CLIENT_ID` y `CLIENT_SECRET` públicos extraídos del binario oficial de Antigravity para permitir la autenticación de los usuarios.
Si intentas hacer `git push` a un fork propio y GitHub bloquea la subida por push-protection:
1. Abre los enlaces que GitHub te provee en el mensaje de error de tu terminal.
2. Selecciona **Permitir/Ignorar** indicando que son claves de cliente públicas incrustadas en un binario.
3. Reintenta el `git push`.
</details>
