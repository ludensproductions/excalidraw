# Excalidraw – Fork ISSIRMAX

Fork de [Excalidraw](https://excalidraw.issirmax.mx) con autenticación de usuarios via **Supabase self-hosted** y dashboard personal de dibujos guardados.

## ¿Qué incluye este fork?

- **Autenticación** (registro / login) con Supabase Auth
- **Dashboard** personal: guarda, carga y gestiona tus dibujos desde cualquier dispositivo
- **Colaboración en tiempo real** a través de WebSockets (`excalidraw-room`)
- **Links de solo lectura**: comparte un tablero colaborativo en modo vista
- **PWA**: instalable como app de escritorio/móvil
- **Supabase self-hosted** con Docker (sin dependencia del CLI de Supabase)

---

## Requisitos previos

| Herramienta             | Versión mínima |
| ----------------------- | -------------- |
| Docker + Docker Compose | 24+            |

> Para desarrollo local sin Docker también necesitas Node.js 18+ y Yarn 1.22+.

---

## Paso 1 — Configurar variables locales

```bash
cp .env.example .env
```

Luego genera las claves de Supabase:

```bash
node docker/generate-keys.js
```

Copia la salida del script en tu `.env` (sección de secrets de Supabase).  
También copia `ANON_KEY` como `VITE_APP_SUPABASE_ANON_KEY` en `.env`.

### URLs

| Servicio         | URL                                                     |
| ---------------- | ------------------------------------------------------- |
| App              | `https://excalidraw.issirmax.mx`                        |
| WebSocket collab | `https://excalidraw-room.issirmax.mx`                   |
| Supabase API     | `https://excalidraw.issirmax.mx/{auth,rest,storage}/v1` |

### Emails de autenticación

GoTrue envía los correos por Gmail SMTP usando solo estas variables del `.env`:

```bash
SYSTEM_EMAIL=correo-del-sistema@gmail.com
EMAIL_APP_KEY=clave-de-app-de-gmail
```

`SYSTEM_EMAIL` se usa como remitente y usuario SMTP. `EMAIL_APP_KEY` debe ser una clave de app de Gmail, no la contraseña normal de la cuenta. La plantilla del correo de recuperación vive en `docker/volumes/auth/templates/recovery.html` y solo muestra el enlace de restablecimiento, sin código OTP alternativo.

### Inicio de sesión con Discord

El botón **Discord** del inicio de sesión funciona una vez activado:

1. En <https://discord.com/developers/applications> crea una aplicación y abre **OAuth2**.
2. En **Redirects** agrega la URL exacta `<API_EXTERNAL_URL>/auth/v1/callback`. En producción: `https://excalidraw.issirmax.mx/auth/v1/callback`
3. Copia el **Client ID** y el **Client Secret** al `.env`:

   ```env
   DISCORD_ENABLED=true
   DISCORD_CLIENT_ID=...
   DISCORD_SECRET=...
   ```

4. Aplica el cambio con `docker compose up -d auth`.

`API_EXTERNAL_URL` y `SITE_URL` deben ser la URL pública en producción (no la de tu máquina). Conviene usar una aplicación de Discord distinta para local y para producción. Si el correo de Discord está verificado y ya existe una cuenta con ese correo, se entra a esa misma cuenta.

### Inicio de sesión con Microsoft

1. En <https://entra.microsoft.com> abre **App registrations → New registration**.
2. Elige quién puede entrar. `MICROSOFT_URL` debe coincidir con esa opción:

   | Supported account types | `MICROSOFT_URL` |
   | --- | --- |
   | Solo tu organización (recomendado) | `https://login.microsoftonline.com/<Directory (tenant) ID>` |
   | Cualquier organización y cuentas personales | `https://login.microsoftonline.com/common` |

3. En **Redirect URI** elige **Web** y agrega `<API_EXTERNAL_URL>/auth/v1/callback` (las mismas URLs que en Discord).
4. En **Certificates & secrets → New client secret** copia el **Value** (no el _Secret ID_). Caduca: anota la fecha para renovarlo.
5. En **Manifest**, pide el correo y el dato que indica si su dominio está verificado:

   ```json
   "optionalClaims": {
     "idToken": [
       { "name": "email", "essential": false },
       { "name": "xms_edov", "essential": false }
     ],
     "accessToken": [],
     "saml2Token": []
   }
   ```

   No omitas `xms_edov`: sin él, GoTrue da por verificado cualquier correo que envíe Microsoft y lo enlaza con la cuenta existente que tenga ese correo.

6. Llena el `.env` y aplica con `docker compose up -d auth`:

   ```env
   MICROSOFT_ENABLED=true
   MICROSOFT_CLIENT_ID=<Application (client) ID>
   MICROSOFT_SECRET=<Value del client secret>
   MICROSOFT_URL=...
   ```

### Migraciones (aplicadas automáticamente al iniciar la BD)

| Orden | Archivo | Qué crea |
| --- | --- | --- |
| 1 | `supabase/migrations/0001_init.sql` | Tablas `profiles`, `boards`, `share_links`, `collab_rooms` + triggers RLS |
| 2 | `supabase/migrations/0002_shared_boards.sql` | Tablas `shared_boards`, `shared_board_members` + políticas RLS |
| 3 | `supabase/migrations/0003_join_existing_shared_board.sql` | Función RPC `join_existing_shared_board` |
| 4 | `supabase/migrations/0004_collab_storage.sql` | Bucket de Storage `excalidraw-files` + políticas |
| 5 | `supabase/migrations/0005_readonly_member.sql` | Columna `read_only` en miembros + actualiza la función RPC |
| 6 | `supabase/migrations/0006_board_comments.sql` | Tabla `board_comments` + políticas |

Una base nueva ya nace con todas las migraciones (`9999-app.sql`). Las que se agreguen después a `supabase/migrations/` se aplican a mano, con la base levantada:

- **Local:** `yarn db:migrate` (corre `scripts/migrate.sh` dentro del contenedor `db`; no hace falta reiniciar nada).
- **Producción:** `bash scripts/update-prod.sh`, que respalda la base, aplica las migraciones y solo entonces reconstruye el frontend. Si una migración falla, se revierte y el script se detiene sin publicar el frontend.

Cada migración aplicada queda registrada en `public.schema_migrations`, así que correrlo de nuevo no repite nada.

> Las variables `VITE_APP_*` se hornean dentro del bundle en tiempo de **build**.  
> Si cambias alguna después de construir, debes reconstruir: `docker compose up -d --build`.

---

## Paso 2 — Levantar la aplicación con Docker

```bash
# Un solo comando levanta todo: Supabase, room server, y la app
docker compose up -d --build
```

Para verificar que todo está corriendo:

```bash
docker compose ps
docker compose logs -f excalidraw
```

Para detener:

```bash
docker compose down
```

### Reconstruir tras cambiar el `.env`

```bash
docker compose up -d --build
```

---

## Paso 3 — Primer administrador

Define `ADMIN_EMAIL` y `ADMIN_PASSWORD` (12 a 50 caracteres) en el `.env` antes del primer arranque. Esa cuenta se crea con rol admin **solo si la base no tiene ninguna cuenta**: después puedes cambiar su contraseña y no se vuelve a crear.

Si la base ya tiene cuentas, da el rol admin a una existente con `ADMIN_EMAIL=persona@empresa.com bash scripts/update-prod.sh`. Ese script también reemplaza la contraseña `12345` de `admin@admin.com` (por `ADMIN_PASSWORD`) y de `test@test.com` (por una aleatoria), que versiones anteriores creaban.

Para resetear la base de datos:

```bash
yarn supabase:reset
```

---

## Desarrollo local (sin Docker para la app)

```bash
# 1. Instalar dependencias
yarn

# 2. Levantar Supabase y el servidor de collab (WebSocket)
yarn supabase:start
yarn collab:up

# 3. Dev server con hot-reload
yarn start
```

Scripts útiles:

```bash
yarn test:typecheck   # Verificación de tipos TypeScript
yarn build            # Build de producción
yarn fix              # Auto-fix de formato y linting
```

---

## Servicios del stack

| Servicio | Imagen | Rol | ¿Usado por la app? |
| --- | --- | --- | --- |
| `db` | `supabase/postgres:15` | PostgreSQL con schemas de auth, storage, API y migraciones de la app. | **Crítico** — toda la persistencia |
| `kong` | `kong:3.9` | API Gateway. Enruta `/auth/v1`, `/rest/v1`, `/storage/v1`. | **Crítico** — punto de entrada de la API |
| `auth` | `supabase/gotrue` | GoTrue: registro, login, sesiones JWT, password reset y envío de emails por Gmail SMTP. | **Crítico** — autenticación de usuarios |
| `auth-email-templates` | `caddy:2-alpine` | Sirve la plantilla HTML interna para recuperación de contraseña sin código OTP visible. | Sí — email de recuperación |
| `rest` | `postgrest/postgrest` | PostgREST: API REST automática sobre las tablas de Postgres. | **Crítico** — acceso a datos |
| `room` | `excalidraw/excalidraw-room` | WebSocket (Socket.IO) para colaboración en tiempo real del canvas. | **Crítico** — colaboración |
| `excalidraw` | build local | App servida por nginx en `:3000`. El bundle se genera con Vite. | **Crítico** — el frontend |
| `storage` | `supabase/storage-api` | API de archivos. Bucket `excalidraw-files` para imágenes/binarios en collab. | Sí — subida de archivos |
| `pooler` | `supabase/supavisor` | Pool de conexiones a Postgres en `:5432` (sesión) y `:6543` (transacción). | Sí — gestión de conexiones |
| `studio` | `supabase/studio` | Dashboard web para administrar la BD: tablas, usuarios, políticas, storage. | **No** — solo desarrollo |
| `meta` | `supabase/postgres-meta` | API que usa Studio para gestionar Postgres (crear tablas, roles, ejecutar queries). | **No** — solo lo usa Studio |

### Sobre `studio` y `meta`

Estos dos servicios **no son usados directamente por la aplicación**. Su propósito es desarrollo y operaciones:

- **`studio`** es la consola de administración de Supabase. Permite navegar las tablas, editar políticas RLS, gestionar usuarios de auth, ver buckets de storage, ejecutar consultas SQL, y monitorear métricas. Es el equivalente a phpMyAdmin pero para Supabase.

- **`meta`** es el backend que Studio usa para comunicarse con Postgres. Sin `meta`, Studio no puede listar tablas ni ejecutar operaciones de administración.

Si desplegás en producción y no necesitás administración visual, podés eliminar ambos servicios del `docker-compose.yml` sin afectar el funcionamiento de la app. Ocupan ~300 MB de RAM entre los dos. Para desarrollo local es muy recomendable mantenerlos.

### Servicios eliminados

- **`realtime`** (Supabase Realtime): escucha cambios en Postgres vía LISTEN/NOTIFY. La app de Excalidraw usa su propio WebSocket (`excalidraw-room`) para colaboración, no Supabase Realtime. Se eliminó para ahorrar ~200 MB de RAM. Si en el futuro se quisieran features como notificaciones live en el dashboard, se puede reactivar agregando el bloque del servicio al `docker-compose.yml`.

- **`functions`** (Edge Runtime): runtime de Deno para edge functions serverless. La app no usa ninguna edge function. Se eliminó para ahorrar recursos.

---

## Estructura del repositorio

```
excalidraw/
├── excalidraw-app/        # Aplicación web (auth, dashboard, collab)
│   ├── auth/              # Login / registro (Supabase Auth)
│   ├── collab/            # Colaboración en tiempo real (WebSocket)
│   └── data/              # Stores de Supabase (boards, shared boards, etc.)
├── packages/
│   ├── excalidraw/        # Librería React del canvas (@excalidraw/excalidraw)
│   ├── common/            # Utilidades compartidas
│   ├── element/           # Lógica de elementos del canvas
│   └── math/              # Utilidades matemáticas
├── supabase/
│   └── migrations/        # SQL de creación de tablas (fuente original)
├── docker/
│   ├── nginx/             # Config nginx para servir la app y proxyear Supabase
│   ├── volumes/           # Config files para Supabase self-hosted
│   │   ├── api/           # Kong gateway (kong.yml, entrypoint)
│   │   ├── auth/          # Plantillas HTML internas para emails de Auth
│   │   ├── db/            # Postgres init scripts (roles, jwt, migrations)
│   │   └── pooler/        # Supavisor config
│   └── generate-keys.js   # Script para generar claves JWT
├── docker-compose.yml     # Orquestación completa: Supabase + app + room
├── Dockerfile             # Build multi-stage de la app
├── .env                   # Variables de entorno (NO subir al repo)
└── .env.example           # Plantilla sin credenciales
```

---

## Notas de seguridad

- `.env` **nunca** debe commitearse — está protegido en `.gitignore`.
- `.env.example` es solo una plantilla, **sin credenciales reales**.
- `VITE_APP_SUPABASE_ANON_KEY` es una clave **pública** diseñada para estar en el frontend; las políticas RLS en Supabase protegen los datos.
- En producción configura `VITE_APP_WS_SERVER_URL` con la URL pública de tu instancia de `excalidraw-room`.
- Para producción real, regenera TODAS las claves (`node docker/generate-keys.js`) y configura HTTPS con un reverse proxy.
- Las contraseñas de los roles de servicio se re-aplican en cada arranque del contenedor `db` a través de un entrypoint wrapper (`excalidraw-db-entrypoint.sh`).
