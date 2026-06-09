# agy-provider

Plugin de [OpenCode](https://opencode.ai) que te da acceso a los modelos de **Antigravity** (Gemini, Claude, GPT-OSS) gratis, usando tu cuenta de Google.

---

## Requisitos

- [OpenCode](https://opencode.ai) instalado
- [Node.js](https://nodejs.org) 20+
- [pnpm](https://pnpm.io) (`npm i -g pnpm`)
- Una cuenta de Google con acceso a [Antigravity](https://antigravity.ai)

---

## Instalación

### 1. Clona el repositorio

```bash
git clone https://github.com/tu-usuario/agy-provider.git
cd agy-provider
```

### 2. Instala dependencias y compila

```bash
pnpm install
pnpm build
```

### 3. Registra el plugin en OpenCode

Abre (o crea) el archivo `~/.config/opencode/opencode.json` y agrega:

```json
{
  "plugins": [
    "/ruta/absoluta/a/agy-provider/dist/index.js"
  ]
}
```

> Reemplaza la ruta con la ubicación real donde clonaste el repo.  
> Ejemplo: `/Users/tu-usuario/Desktop/agy-provider/dist/index.js`

### 4. Inicia OpenCode y autentícate

```bash
opencode
```

Al arrancar, OpenCode detecta el plugin y te pedirá que inicies sesión:

1. Selecciona **Antigravity** como proveedor
2. Elige **Sign in with Google (Antigravity)**
3. Se abrirá el navegador → inicia sesión con tu cuenta de Google
4. Listo ✅ — el token se guarda automáticamente

---

## Modelos disponibles

| Modelo | Nombre | Contexto | Razonamiento |
|--------|--------|----------|:------------:|
| `gemini-3.5-flash-low` | Gemini 3.5 Flash (Low) | 1M tokens | ✅ |
| `gemini-3-flash-agent` | Gemini 3.5 Flash (High) | 1M tokens | ✅ |
| `gemini-3.5-flash-extra-low` | Gemini 3.5 Flash (Medium) | 1M tokens | ✅ |
| `gemini-3.1-pro-low` | Gemini 3.1 Pro (Low) | 1M tokens | ✅ |
| `gemini-pro-agent` | Gemini 3.1 Pro (High) | 1M tokens | ✅ |
| `claude-sonnet-4-6` | Claude Sonnet 4.6 | 250K tokens | ✅ |
| `claude-opus-4-6-thinking` | Claude Opus 4.6 | 250K tokens | ✅ |
| `gpt-oss-120b-medium` | GPT-OSS 120B | 131K tokens | ❌ |

> Los modelos se descubren dinámicamente al iniciar — si Antigravity agrega nuevos modelos, aparecerán solos sin actualizar el plugin.

---

## Uso rápido

```bash
# Abrir OpenCode con un modelo específico
opencode --model agy/gemini-3.5-flash-low

# O simplemente abrir y seleccionar el modelo desde la interfaz
opencode
```

---

## Actualizar

```bash
git pull
pnpm build
```

---

## Cómo funciona

```
OpenCode → @ai-sdk/google → Proxy local → API de Antigravity
```

El plugin levanta un proxy HTTP local que traduce las llamadas de `@ai-sdk/google` al formato interno de Antigravity (`v1internal:generateContent`), gestiona el token OAuth automáticamente y lo refresca antes de que expire.

