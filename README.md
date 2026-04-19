# AI Automation — Autonomous GitHub Worker

Sistema autónomo que procesa tareas de desarrollo en repositorios de GitHub usando Claude Code CLI.
Cada tarea clona el repositorio en un workspace aislado, ejecuta Claude Code, valida el resultado y abre un Pull Request automáticamente.

---

## Índice

1. [Arquitectura](#arquitectura)
2. [Requisitos previos](#requisitos-previos)
3. [Instalación local](#instalación-local)
4. [Variables de entorno](#variables-de-entorno)
5. [Tutorial: primera tarea de extremo a extremo](#tutorial-primera-tarea-de-extremo-a-extremo)
6. [Referencia de API](#referencia-de-api)
7. [Ciclo de vida de una tarea](#ciclo-de-vida-de-una-tarea)
8. [Despliegue en Railway](#despliegue-en-railway)
9. [Solución de problemas](#solución-de-problemas)

---

## Arquitectura

```
┌──────────────────────────────────────────────────────────────┐
│                          Express API                          │
│  /tasks   /repos/config   /admin/rescue   /admin/claude/check │
└───────────────────────────┬──────────────────────────────────┘
                            │
                  ┌─────────▼──────────┐
                  │  Task Scheduler    │  ← cron cada 60 s
                  │  (node-cron)       │    rescata tareas stuck
                  └─────────┬──────────┘
                            │ claimNextTask() — atómico (findOneAndUpdate)
                  ┌─────────▼──────────┐
                  │  Worker Service    │  ← PQueue (concurrencia configurable)
                  └──┬──┬──┬──┬──┬────┘
                     │  │  │  │  │
            workspace│  │clone│  │Claude CLI
                     │  │     │  │
               ┌─────┘  │  ┌──┘  └─────────────────────┐
               │        │  │                            │
         ┌─────▼──┐ ┌───▼──▼────────┐ ┌─────────────┐ ┌▼──────────┐
         │Workspace│ │  Git Service  │ │Claude Service│ │Validation │
         │ (tmp)   │ │clone / branch │ │spawn --print │ │lint + test│
         │         │ │     / push    │ │              │ │           │
         └─────────┘ └──────────────┘ └─────────────┘ └─────┬─────┘
                                                              │ OK
                                                     ┌────────▼──────┐
                                                     │GitHub Service  │
                                                     │create PR only  │
                                                     │(idempotente)   │
                                                     └───────────────┘
```

### Flujo interno del worker (10 pasos)

| Paso | Acción |
|------|--------|
| 1 | Cargar config del repo (falla rápido si no existe) |
| 2 | Crear workspace aislado en `/tmp` |
| 3 | Clonar repositorio con token HTTPS |
| 4 | **Pre-crear branch** `task/{id}` — Claude nunca toca `main` |
| 5 | Ejecutar Claude Code CLI (`--print`) con prompt estructurado |
| 6 | Validar estado git: branch correcto, ≥1 commit nuevo, tree limpio |
| 7 | Ejecutar `install → lint → test` (aborta en el primer fallo) |
| 8 | Push del branch al remote |
| 9 | Crear PR via GitHub API (idempotente: devuelve el existente si ya hay uno) |
| 10 | Marcar tarea como `done` y limpiar workspace |

### Separación de responsabilidades

| Capa | Descripción |
|---|---|
| `api/` | Controladores HTTP, sin lógica de negocio |
| `services/` | Lógica de dominio: worker, git, claude, github, validación |
| `repositories/` | Acceso a MongoDB, queries atómicas |
| `models/` | Esquemas Mongoose con validaciones |
| `scheduler/` | Cron + rescue de tareas stuck, exporta `runRescue()` |
| `utils/` | Logger, sanitización de inputs, gestión de workspaces, startup checks |

---

## Requisitos previos

| Herramienta | Versión mínima | Para qué se usa |
|---|---|---|
| Node.js | 20 LTS | Runtime |
| npm | 10+ | Gestor de paquetes |
| MongoDB | 6+ | Base de datos de tareas |
| Git CLI | 2.30+ | Clonar repos y push |
| Claude Code CLI | última | Ejecutar tareas de código |
| Cuenta GitHub | — | PAT con permisos `repo` + `pull_requests` |

### Instalar Claude Code CLI

```bash
npm install -g @anthropic-ai/claude-code
claude --version   # verifica que funciona
```

El servidor verifica el binario automáticamente en el arranque y registra una advertencia si no lo encuentra. También puedes comprobarlo en caliente con `POST /admin/claude/check`.

### Crear un GitHub Personal Access Token (PAT)

1. Ve a **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens**
2. Crea un nuevo token con:
   - **Repository access:** los repos que quieras automatizar
   - **Permissions → Repository:**
     - `Contents`: Read & Write
     - `Pull requests`: Read & Write
     - `Metadata`: Read (obligatorio)
3. Copia el token — lo necesitarás como `GITHUB_TOKEN`

---

## Instalación local

```bash
# 1. Clona este repositorio
git clone https://github.com/tu-usuario/ai-automation.git
cd ai-automation

# 2. Instala dependencias
npm install

# 3. Crea tu archivo .env
cp .env.example .env
# Edita .env y rellena los valores (ver sección siguiente)

# 4. Compila TypeScript
npm run build

# 5. Arranca en modo desarrollo (hot-reload)
npm run dev

# O arranca el build de producción
npm start
```

El servidor arranca en `http://localhost:3000`.  
Verifica que todo está bien:

```bash
curl http://localhost:3000/health
# {"status":"ok","db":"connected","worker":{"queued":0,"running":0,"concurrency":1},...}

curl http://localhost:3000/admin/health
# {"claude":{"available":true,"version":"1.x.x","path":"claude"},"worker":{...}}
```

---

## Variables de entorno

Copia `.env.example` a `.env` y rellena cada valor:

```env
# ── Servidor ────────────────────────────────────────────────
PORT=3000
NODE_ENV=development   # usa "production" en Railway

# ── MongoDB ─────────────────────────────────────────────────
MONGODB_URI=mongodb://localhost:27017/ai-automation

# ── GitHub ──────────────────────────────────────────────────
GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx

# ── Claude Code CLI ─────────────────────────────────────────
CLAUDE_CLI_PATH=claude          # o ruta absoluta si no está en PATH
CLAUDE_TIMEOUT_MS=600000        # 10 minutos por tarea

# ── Scheduler ────────────────────────────────────────────────
SCHEDULER_INTERVAL_MS=60000     # revisar cada 60 segundos

# ── Worker ───────────────────────────────────────────────────
WORKER_MAX_CONCURRENT=1         # tareas en paralelo
WORKSPACE_BASE_DIR=/tmp/ai-automation-workspaces
```

---

## Tutorial: primera tarea de extremo a extremo

### Paso 1 — Arrancar el servidor

```bash
npm run dev
```

Logs esperados al arrancar:
```
[info] Connecting to MongoDB…
[info] MongoDB connected
[info] Claude Code CLI detected { path: 'claude', version: '1.x.x' }
[info] Scheduler started { cronExpression: '* * * * *' }
[info] HTTP server listening on port 3000
```

> Si ves `[warn] Claude Code CLI not found` en lugar de la línea de detección,
> revisa `CLAUDE_CLI_PATH` antes de continuar. Ver [solución](#claude-code-exited-with-code-1).

---

### Paso 2 — Registrar la configuración del repositorio

El sistema valida que exista config **en el momento de crear la tarea** — si no la registras primero, `POST /tasks` devuelve un error `422` inmediatamente, antes de gastar ningún slot de ejecución.

```bash
curl -s -X POST http://localhost:3000/repos/config \
  -H "Content-Type: application/json" \
  -d '{
    "repo": "tu-usuario/tu-repo",
    "baseBranch": "main",
    "lintCommand": "npm run lint",
    "testCommand": "npm test",
    "claudeConfigPath": ".claude"
  }' | jq .
```

Respuesta exitosa:
```json
{
  "_id": "6650a1b2c3d4e5f6a7b8c9d0",
  "repo": "tu-usuario/tu-repo",
  "baseBranch": "main",
  "lintCommand": "npm run lint",
  "testCommand": "npm test",
  "claudeConfigPath": ".claude",
  "createdAt": "2026-04-19T10:00:00.000Z",
  "updatedAt": "2026-04-19T10:00:00.000Z"
}
```

> **Nota:** Si tu proyecto usa yarn o pnpm, ajusta los comandos:
> `"lintCommand": "yarn lint"`, `"testCommand": "yarn test"`

---

### Paso 3 — Crear la primera tarea

```bash
curl -s -X POST http://localhost:3000/tasks \
  -H "Content-Type: application/json" \
  -d '{
    "repo": "tu-usuario/tu-repo",
    "title": "Add input validation to user registration endpoint",
    "description": "The POST /api/users endpoint currently accepts any value for the email field without validation. Add proper email format validation using the existing validation library in the project. Return a 422 status with a descriptive error message when the email is invalid. Do not change any other behavior.",
    "priority": 5,
    "maxAttempts": 3
  }' | jq .
```

Respuesta exitosa:
```json
{
  "_id": "6650a2b3c4d5e6f7a8b9c0d1",
  "repo": "tu-usuario/tu-repo",
  "title": "Add input validation to user registration endpoint",
  "status": "pending",
  "priority": 5,
  "attempts": 0,
  "maxAttempts": 3,
  "scheduledAt": "2026-04-19T10:01:00.000Z",
  "logs": [],
  "createdAt": "2026-04-19T10:01:00.000Z"
}
```

Si el repo no tiene config registrada recibirás:
```json
{ "error": "No configuration found for repo \"tu-usuario/tu-repo\". Register it first via POST /repos/config..." }
```

Guarda el `_id` — lo usarás en los siguientes pasos.

---

### Paso 4 — Ejecutar la tarea inmediatamente (opcional)

Por defecto el scheduler recoge la tarea en el próximo tick (máximo 60 segundos).  
Para ejecutarla ahora mismo:

```bash
TASK_ID="6650a2b3c4d5e6f7a8b9c0d1"
curl -s -X POST http://localhost:3000/tasks/$TASK_ID/run | jq .
```

---

### Paso 5 — Monitorizar el progreso

```bash
TASK_ID="6650a2b3c4d5e6f7a8b9c0d1"

# Resumen rápido
curl -s http://localhost:3000/tasks/$TASK_ID | jq '{status, attempts, result}'

# Polling cada 5 segundos hasta que termine
watch -n 5 "curl -s http://localhost:3000/tasks/$TASK_ID | jq '{status, attempts, result}'"

# Logs completos con filtro por nivel (útil para depurar)
curl -s "http://localhost:3000/admin/tasks/$TASK_ID/logs?level=error" | jq .

# Filtrar por paso de validación
curl -s "http://localhost:3000/admin/tasks/$TASK_ID/logs?step=test" | jq .
```

#### Estados posibles

| Estado | Descripción |
|---|---|
| `pending` | En cola, esperando al worker |
| `in_progress` | Claude Code está ejecutándose |
| `done` | PR creado con éxito |
| `failed` | Falló — consulta los logs |

#### Tarea completada con éxito

```json
{
  "status": "done",
  "attempts": 1,
  "result": {
    "prUrl": "https://github.com/tu-usuario/tu-repo/pull/42",
    "commitSha": "a1b2c3d4e5f6...",
    "branch": "task/6650a2b3c4d5e6f7a8b9c0d1"
  }
}
```

---

### Paso 6 — Reintentar si falla

```bash
# Ver solo los logs de error
curl -s "http://localhost:3000/admin/tasks/$TASK_ID/logs?level=error" | jq '.logs[].message'

# Reintentar (solo funciona si attempts < maxAttempts)
curl -s -X POST http://localhost:3000/tasks/$TASK_ID/retry | jq '{status, attempts}'
```

---

### Logs del servidor durante la ejecución

```
[info]  Task claimed, enqueuing { taskId: '...', repo: 'tu-usuario/tu-repo' }
[info]  [task:...] Processing task: Add input validation...
[info]  Workspace created { workspaceDir: '/tmp/ai-automation-workspaces/task-...' }
[info]  Cloning repository { repo: 'tu-usuario/tu-repo' }
[info]  Repository cloned
[info]  Branch created and checked out { branchName: 'task/6650...' }
[info]  Executing Claude Code { taskId: '...' }
[debug] [claude stdout] Modifying src/routes/users.ts...
[debug] [claude stdout] TASK_COMPLETE
[info]  Git validation passed { branch: 'task/6650...', newCommits: 1 }
[info]  Running validation step: install { durationMs: 12400 }
[info]  Validation step passed: install
[info]  Running validation step: lint { durationMs: 3200 }
[info]  Validation step passed: lint
[info]  Running validation step: test { durationMs: 8900 }
[info]  Validation step passed: test
[info]  Branch pushed: task/6650...
[info]  Pull request created { prNumber: 42, prUrl: 'https://github.com/...' }
[info]  Task completed successfully { taskId: '...', prUrl: 'https://...' }
```

---

## Referencia de API

### Tareas

#### `POST /tasks` — Crear tarea

Valida que el repo tenga configuración registrada. Devuelve `422` si no la tiene.

```http
POST /tasks
Content-Type: application/json

{
  "repo": "owner/repo",          // requerido — formato "owner/repo"
  "title": "string",             // requerido — título breve (max 200 chars)
  "description": "string",       // requerido — descripción detallada para Claude
  "priority": 0,                 // opcional — número mayor = más prioritario (default: 0)
  "maxAttempts": 3,              // opcional — reintentos máximos (default: 3)
  "scheduledAt": "ISO-8601"      // opcional — cuándo ejecutar (default: ahora)
}
```

#### `GET /tasks` — Listar tareas

```http
GET /tasks
GET /tasks?status=pending
GET /tasks?status=pending,failed
```

#### `GET /tasks/:id` — Ver tarea

```http
GET /tasks/6650a2b3c4d5e6f7a8b9c0d1
```

#### `POST /tasks/:id/run` — Ejecutar tarea ahora

Fuerza la ejecución inmediata de una tarea en estado `pending`.

```http
POST /tasks/6650a2b3c4d5e6f7a8b9c0d1/run
```

#### `POST /tasks/:id/retry` — Reintentar tarea fallida

Resetea una tarea `failed` a `pending`. Solo funciona si `attempts < maxAttempts`.

```http
POST /tasks/6650a2b3c4d5e6f7a8b9c0d1/retry
```

---

### Repositorios

#### `POST /repos/config` — Crear o actualizar configuración de repo

```http
POST /repos/config
Content-Type: application/json

{
  "repo": "owner/repo",          // requerido
  "baseBranch": "main",          // opcional (default: "main")
  "lintCommand": "npm run lint", // requerido
  "testCommand": "npm test",     // requerido
  "claudeConfigPath": ".claude"  // opcional (default: ".claude")
}
```

#### `GET /repos` — Listar configuraciones

```http
GET /repos
```

#### `GET /repos/:owner/:repo` — Ver configuración de un repo

```http
GET /repos/tu-usuario/tu-repo
```

---

### Admin

#### `GET /admin/health` — Estado detallado del sistema

Devuelve disponibilidad del Claude CLI, estado de la cola del worker y timestamp.

```http
GET /admin/health
```

```json
{
  "claude": {
    "available": true,
    "version": "1.x.x",
    "path": "claude"
  },
  "worker": {
    "queued": 0,
    "running": 1,
    "concurrency": 1
  },
  "timestamp": "2026-04-19T10:00:00.000Z"
}
```

#### `POST /admin/claude/check` — Verificar Claude CLI en caliente

Fuerza una re-comprobación del binario `claude`. Útil tras cambiar `CLAUDE_CLI_PATH`.  
Devuelve `200` si está disponible, `503` si no.

```http
POST /admin/claude/check
```

```json
{ "available": true, "version": "1.x.x", "path": "claude" }
```

#### `POST /admin/rescue` — Rescatar tareas stuck

Lanza el sweep de rescate manualmente, sin esperar al próximo tick del cron.
Indicado tras un crash del worker o un reinicio inesperado del proceso.

```http
POST /admin/rescue
```

```json
{
  "message": "Rescue sweep completed. 2 rescheduled, 1 marked failed.",
  "rescheduled": 2,
  "failed": 1,
  "ids": ["6650...", "6651...", "6652..."]
}
```

#### `GET /admin/tasks/:id/logs` — Logs estructurados de una tarea

Devuelve el array de logs con soporte de filtros por nivel y por paso.

```http
GET /admin/tasks/6650a2b3c4d5e6f7a8b9c0d1/logs
GET /admin/tasks/6650a2b3c4d5e6f7a8b9c0d1/logs?level=error
GET /admin/tasks/6650a2b3c4d5e6f7a8b9c0d1/logs?step=test
GET /admin/tasks/6650a2b3c4d5e6f7a8b9c0d1/logs?level=error&step=lint
```

```json
{
  "taskId": "6650a2b3c4d5e6f7a8b9c0d1",
  "status": "failed",
  "totalLogs": 12,
  "filteredLogs": 2,
  "logs": [
    {
      "timestamp": "2026-04-19T10:03:10.000Z",
      "level": "error",
      "message": "Validation step: test",
      "meta": {
        "success": false,
        "exitCode": 1,
        "durationMs": 9200,
        "stderr": "Error: expect(received).toBe(expected)..."
      }
    }
  ]
}
```

---

### Health check

```http
GET /health
```

```json
{
  "status": "ok",
  "db": "connected",
  "worker": { "queued": 0, "running": 1, "concurrency": 1 },
  "uptime": 3600,
  "timestamp": "2026-04-19T10:00:00.000Z"
}
```

---

## Ciclo de vida de una tarea

```
           POST /tasks
           (valida config)
               │
               ▼
           [pending] ◄────────── POST /tasks/:id/retry
               │                 (si attempts < maxAttempts)
               │ scheduler tick (≤60s) o POST /tasks/:id/run
               ▼
         [in_progress]
          │         │
     éxito│         │fallo
          │         │
          ▼         ▼
        [done]   [failed] ──► reintento automático con 60s back-off
          │
          └── PR abierto en GitHub
```

### Reglas de reintento

- Tras cada fallo, la tarea se reprograma automáticamente con 60 segundos de espera.
- Si `attempts == maxAttempts`, el estado queda como `failed` permanentemente.
- El scheduler rescata tareas que llevan más de 20 minutos en `in_progress` (worker crasheado).
- `POST /admin/rescue` fuerza el rescate de forma inmediata sin esperar al cron.

---

## Escribir buenas descripciones para Claude

La calidad del resultado depende directamente de cuán específica sea la `description`.

### ✅ Descripción buena

```json
{
  "title": "Add rate limiting to /api/auth/login",
  "description": "The POST /api/auth/login endpoint has no rate limiting. Add a maximum of 5 failed login attempts per IP per 15-minute window using the express-rate-limit package which is already installed. Return 429 with the message 'Too many login attempts, please try again later' when the limit is exceeded. Do not modify any other endpoint. The existing tests are in tests/auth.test.ts."
}
```

### ❌ Descripción vaga (evitar)

```json
{
  "title": "Fix auth",
  "description": "The login is not secure, please improve it."
}
```

### Guía rápida

| Elemento | Por qué importa |
|---|---|
| Endpoint o archivo concreto | Claude va directo al cambio, no analiza todo el repo |
| Comportamiento esperado exacto | Evita interpretaciones incorrectas |
| Qué NO debe cambiar | Previene refactors no deseados |
| Dónde están los tests | Claude puede verificar que no los rompe |
| Librerías ya instaladas | Claude no añade dependencias innecesarias |

---

## Despliegue en Railway

### 1. Crear el proyecto en Railway

```bash
npm install -g @railway/cli
railway login
railway init
```

### 2. Añadir MongoDB

En el dashboard de Railway: **New → Database → MongoDB**  
Railway generará automáticamente la variable `MONGODB_URL`.

### 3. Configurar variables de entorno

En Railway → tu servicio → **Variables**:

```
NODE_ENV=production
MONGODB_URI=${{MongoDB.MONGODB_URL}}
GITHUB_TOKEN=ghp_xxxx
CLAUDE_CLI_PATH=claude
CLAUDE_TIMEOUT_MS=600000
WORKER_MAX_CONCURRENT=1
WORKSPACE_BASE_DIR=/tmp/ai-automation-workspaces
PORT=3000
```

### 4. Instalar Claude Code CLI en el contenedor

Railway ejecuta en contenedores Debian. Añade un `nixpacks.toml`:

```toml
# nixpacks.toml
[phases.setup]
nixPkgs = ["nodejs_20", "git"]

[phases.install]
cmds = [
  "npm ci",
  "npm install -g @anthropic-ai/claude-code"
]

[start]
cmd = "npm start"
```

Tras el primer despliegue verifica que el CLI fue detectado:

```bash
curl https://tu-proyecto.up.railway.app/admin/claude/check
# {"available":true,"version":"1.x.x","path":"claude"}
```

### 5. Desplegar

```bash
railway up
railway logs --follow
```

---

## Solución de problemas

### La tarea queda en `in_progress` indefinidamente

**Causa:** el proceso worker crasheó entre pasos sin actualizar el estado en MongoDB.

**Solución automática:** el scheduler rescata estas tareas pasados 20 minutos y las resetea a `pending` o `failed` según los intentos restantes.

**Solución inmediata** (sin esperar al cron):

```bash
curl -s -X POST http://localhost:3000/admin/rescue | jq .
# {"message":"Rescue sweep completed. 1 rescheduled, 0 marked failed.","rescheduled":1,"failed":0,"ids":["6650..."]}
```

---

### `No configuration found for repo "owner/repo"`

El repo no tiene configuración registrada. A diferencia de versiones anteriores, este error se devuelve en el momento de crear la tarea (`POST /tasks` → `422`), no al ejecutarla.

**Solución:**

```bash
curl -s -X POST http://localhost:3000/repos/config \
  -H "Content-Type: application/json" \
  -d '{
    "repo": "owner/repo",
    "lintCommand": "npm run lint",
    "testCommand": "npm test"
  }' | jq .
```

Luego vuelve a crear la tarea.

---

### `Claude Code exited with code 1`

**Diagnóstico rápido:**

```bash
# Ver el motivo exacto del fallo
curl -s "http://localhost:3000/admin/tasks/$TASK_ID/logs?level=error" | jq '.logs[].message'

# Verificar que el CLI está disponible
curl -s -X POST http://localhost:3000/admin/claude/check | jq .
```

El servidor también comprueba el CLI en el arranque — si no está disponible verás:
```
[warn] Claude Code CLI not found at "claude". Tasks will fail until it is installed...
```

**Causas frecuentes y soluciones:**

| Causa | Solución |
|---|---|
| `claude` no está en `PATH` | `npm install -g @anthropic-ai/claude-code` o ajusta `CLAUDE_CLI_PATH` |
| Ruta absoluta incorrecta | Comprueba con `which claude` y actualiza `.env` |
| Timeout demasiado corto | Aumenta `CLAUDE_TIMEOUT_MS` (default: 600 000 ms) |
| Error de autenticación de Claude | Ejecuta `claude login` en el servidor |

---

### Branch incorrecto tras ejecución de Claude

El sistema **pre-crea el branch** `task/{id}` antes de invocar a Claude, por lo que Claude arranca directamente en el branch correcto y nunca necesita hacer `git checkout`. El prompt le indica explícitamente que no debe cambiar de branch.

Si el worker detecta que Claude cambió de branch igualmente, lanza este error:

```
Expected branch "task/6650..." but found "main" after Claude execution.
```

**Solución:** reintenta la tarea. Si el error se repite revisa si el repo tiene un hook de git o un script de setup que fuerza un checkout.

```bash
curl -s -X POST http://localhost:3000/tasks/$TASK_ID/retry | jq '{status, attempts}'
```

---

### Validation failed at step "test" (o "lint")

Los tests o el linter fallaron tras los cambios de Claude.

**Diagnóstico detallado:**

```bash
# Ver el stderr completo del paso que falló
curl -s "http://localhost:3000/admin/tasks/$TASK_ID/logs?step=test&level=error" \
  | jq '.logs[].meta.stderr'
```

El sistema reintenta la tarea automáticamente si `attempts < maxAttempts`. Si sigue fallando, el problema probablemente está en la descripción de la tarea — añade más contexto sobre los tests existentes y qué no debe cambiar.

---

### `GitHub API 422` al crear el PR

Este error **ya no falla la tarea**. El sistema detecta automáticamente si ya existe un PR abierto para el branch y devuelve su URL en lugar de intentar crear uno nuevo.

Si ves un `422` en los logs a pesar de esto, significa que el error tiene otra causa:

| Mensaje de GitHub | Causa | Solución |
|---|---|---|
| `A pull request already exists` | Nunca debería llegar aquí — se resuelve automáticamente | — |
| `head sha is the same as base sha` | El branch no tiene commits nuevos | Revisa el paso de git validation |
| `Invalid value for 'base'` | `baseBranch` no existe en el repo | Corrige la config del repo via `POST /repos/config` |
| `Resource not accessible by integration` | El token no tiene permiso `pull_requests: write` | Regenera el PAT con los permisos correctos |

---

## Estructura de logs de una tarea

Cada tarea almacena un array `logs` con el historial completo. Usa `GET /admin/tasks/:id/logs` para acceder a ellos con filtros:

```bash
# Todos los logs
curl -s http://localhost:3000/admin/tasks/$TASK_ID/logs | jq .

# Solo errores
curl -s "http://localhost:3000/admin/tasks/$TASK_ID/logs?level=error" | jq '.logs'

# Solo el paso de lint
curl -s "http://localhost:3000/admin/tasks/$TASK_ID/logs?step=lint" | jq '.logs'
```

Ejemplo de respuesta:

```json
{
  "taskId": "6650a2b3c4d5e6f7a8b9c0d1",
  "status": "done",
  "totalLogs": 14,
  "filteredLogs": 14,
  "logs": [
    {
      "timestamp": "2026-04-19T10:01:00.000Z",
      "level": "info",
      "message": "Processing task: Add input validation...",
      "meta": { "repo": "tu-usuario/tu-repo" }
    },
    {
      "timestamp": "2026-04-19T10:01:05.000Z",
      "level": "info",
      "message": "Branch created: task/6650...",
      "meta": {}
    },
    {
      "timestamp": "2026-04-19T10:01:15.000Z",
      "level": "info",
      "message": "Git validation passed",
      "meta": { "branch": "task/6650...", "newCommits": 1 }
    },
    {
      "timestamp": "2026-04-19T10:02:40.000Z",
      "level": "info",
      "message": "Pull request created: https://github.com/tu-usuario/tu-repo/pull/42"
    }
  ]
}
```
