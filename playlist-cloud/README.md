# Playlist Cloud Backend (Docker)

Backend ligero para gestionar playlists en PostgreSQL (sin usuarios), pensado para usar una `ownerKey` por dispositivo/app.

Incluye:

- `db`: PostgreSQL 16
- `api`: REST API Node.js/Express
- `cloudflared` opcional para exponer la API por túnel

## 1) Requisitos

- Docker + Docker Compose
- (Opcional) cuenta Cloudflare Tunnel si quieres exponer por internet

## 2) Configurar variables

```bash
cd playlist-cloud
cp .env.example .env
```

Edita `.env` y cambia al menos:

- `POSTGRES_PASSWORD`
- `PLAYLIST_API_PASSWORD`

## 3) Levantar contenedores (local)

```bash
docker compose up -d --build
```

Verifica:

```bash
docker compose ps
curl http://localhost:3000/health
curl -u "david:TU_PASSWORD" "http://localhost:3000/v1/playlists?ownerKey=david"
```

Respuesta esperada:

```json
{"ok":true,"now":"..."}
```

## 4) Endpoints disponibles

Base URL local: `http://localhost:3000`

- `GET /health`
- `GET /v1/playlists?ownerKey=...`
- `POST /v1/playlists`
- `GET /v1/playlists/:id?ownerKey=...`
- `PATCH /v1/playlists/:id`
- `DELETE /v1/playlists/:id?ownerKey=...`
- `POST /v1/playlists/:id/tracks`
- `DELETE /v1/playlists/:id/tracks/:index?ownerKey=...`

### Ejemplos rápidos con curl

Crear playlist:

```bash
curl -X POST http://localhost:3000/v1/playlists \
  -H "Content-Type: application/json" \
  -d '{
    "ownerKey":"device-david-001",
    "name":"Favoritas Tidal"
  }'
```

Listar playlists:

```bash
curl "http://localhost:3000/v1/playlists?ownerKey=device-david-001"
```

Añadir canciones:

```bash
curl -X POST http://localhost:3000/v1/playlists/<PLAYLIST_ID>/tracks \
  -H "Content-Type: application/json" \
  -d '{
    "ownerKey":"device-david-001",
    "songs":[
      {"id":"370376333","title":"Como Camarón","artist":"...","duration":207},
      {"id":"123456789","title":"Otra","artist":"...","duration":180}
    ]
  }'
```

## 5) Cloudflared tunnel (opcional)

1. Crea un Tunnel en Cloudflare Zero Trust.
2. Configura un hostname público que apunte al servicio `http://api:3000` (dentro de Docker).
3. Copia el token del tunnel y ponlo en `.env`:

```env
CLOUDFLARED_TUNNEL_TOKEN=...
```

4. Arranca con perfil `tunnel`:

```bash
docker compose --profile tunnel up -d
```

## 6) Parar / limpiar

Parar:

```bash
docker compose down
```

Parar y borrar volumen de datos:

```bash
docker compose down -v
```

## Notas de seguridad

- El backend soporta `Basic Auth` para `/v1/*` usando `PLAYLIST_API_USERNAME` y `PLAYLIST_API_PASSWORD`.
- Si activas esas variables, el usuario autenticado se usa también como `ownerKey` efectivo.
- Restringe CORS en producción (`CORS_ORIGIN`) y evita credenciales débiles.
