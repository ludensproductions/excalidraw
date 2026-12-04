# Desarrollo local con Docker

Todo el entorno local (Supabase, servidor de colaboración y el front con Vite) se levanta con un solo comando y el front se recarga solo al guardar cambios.

## Uso diario

```powershell
docker compose up -d
```

- App: http://localhost:3000
- Los cambios en `excalidraw-app/` y `packages/` se ven en el navegador al guardar (recarga en caliente). No hace falta `yarn start` ni reiniciar nada.
- El contenedor `excalidraw-dev` arranca solo con Docker Desktop (`restart: unless-stopped`).

Requisito: `.env` con `COMPOSE_PROFILES=dev` (ya viene así en local).

## Comandos útiles

```powershell
docker compose logs -f excalidraw-dev     # ver la salida de Vite
docker compose restart excalidraw-dev     # tras cambiar .env o vite.config.mts
```

Después de cambiar `package.json` / `yarn.lock` basta con reiniciar `excalidraw-dev`: al arrancar corre `yarn install` (si no hubo cambios no hace nada).

## Cómo funciona

- Servicio `excalidraw-dev` en `docker-compose.yml` (perfil `dev`): imagen `node:24`, el repo montado en `/opt/node_app` y Vite en el puerto 3000.
- Las carpetas `node_modules` viven en volúmenes de Docker (`dev-node-modules*`) porque los binarios de Windows no sirven en Linux. Tus `node_modules` de Windows no se tocan.
- En Windows los cambios de archivos no llegan al contenedor por eventos, así que Vite revisa por _polling_ cada 300 ms (`EXCALIDRAW_DOCKER_DEV=true` en `vite.config.mts`).
- Vite reenvía `/auth/v1`, `/rest/v1` y `/storage/v1` a Kong dentro de la red de Docker (`VITE_APP_DEV_PROXY_TARGET=http://kong:8000`).

## Seguir usando `yarn start` en Windows

También funciona: detén antes el contenedor para liberar el puerto 3000.

```powershell
docker compose stop excalidraw-dev
yarn start
```

## Probar el build de producción en local

El servicio `excalidraw` (perfil `prod`) usa el mismo puerto; detén `excalidraw-dev` antes:

```powershell
docker compose stop excalidraw-dev
docker compose --profile prod up -d --build excalidraw
```

Al terminar, quítalo para que no se vuelva a encender solo con Docker Desktop y vuelve al de desarrollo:

```powershell
docker compose --profile prod rm -sf excalidraw
docker compose up -d
```

El build de producción registra un _service worker_ que guarda la app en caché. Si después de volver a desarrollo ves una versión vieja, en DevTools → Application → Service Workers → _Unregister_ y recarga.
