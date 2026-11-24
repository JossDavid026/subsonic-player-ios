# Subsonic Móvil

Subsonic Player es una aplicación móvil de música de código abierto, desarrollada con React Native y Expo, que nació de una necesidad muy concreta: tener control total sobre la experiencia de escucha musical, sin depender de plataformas de streaming comerciales que dictan cómo, qué y cuándo escuchar.

Lo que distingue a esta aplicación no es solo lo que hace, sino cómo lo hace: cada detalle fue construido pensando en la personalización, la privacidad y la experiencia del usuario. La música permanece en tu servidor y tú decides cómo disfrutarla.

## Características

- 🎵 **Streaming Subsonic** — Reproduce tu biblioteca desde Navidrome, Airsonic y otros servidores compatibles.
- 🎨 **Temas dinámicos** — Instala temas desde una URL, crea los tuyos y transforma la apariencia de la aplicación.
- 🎛️ **Ecualizador avanzado con AutoEQ** — Incluye presets, efectos de audio y perfiles para modelos reales de auriculares.
- 📱 **Widgets configurables** — Elige distintos estilos y controla la reproducción desde la pantalla de inicio.
- 💿 **Vinilo animado y fondos dinámicos** — Una experiencia visual inmersiva, además de funcional.
- 📖 **Letras sincronizadas** — Sigue la letra en tiempo real durante la reproducción.
- ⏰ **Alarma musical y temporizador de sueño** — Integra tu biblioteca en la rutina diaria.
- ⬇️ **Descargas y reproducción sin conexión** — Conserva música en el dispositivo con soporte para tareas en segundo plano.
- 📺 **Vinculación con TV** — Conecta dispositivos mediante un flujo de emparejamiento.
- 🔍 **Biblioteca y búsqueda** — Explora artistas, álbumes, canciones y listas de reproducción.
- 🔀 **Cola, repetición y modo aleatorio** — Control completo sobre el orden de reproducción.
- 📊 **Tu año en música** — Minutos, canciones y artistas, con escuchas sincronizadas entre dispositivos de tu cuenta desde la versión 1.6.0.
- 🐍 **Cómete la playlist** — Cada portada que come el gusanito hace sonar esa canción y aumenta la cola.
- 🔐 **Configuración segura** — Credenciales protegidas y validaciones de red y rutas.

## Servidores compatibles

- [Navidrome](https://www.navidrome.org/)
- [Airsonic / Airsonic-Advanced](https://airsonic.github.io/)
- [Subsonic](http://www.subsonic.org/)
- [Gonic](https://github.com/sentriz/gonic)
- [Funkwhale](https://funkwhale.audio/) mediante su API Subsonic
- [Ampache](https://ampache.org/) mediante su API Subsonic

## Instalación para desarrollo

### Requisitos

- Node.js 18 o superior
- JDK y Android SDK para ejecutar la compilación nativa
- Un servidor compatible con la API Subsonic

### Preparación

```bash
git clone https://git.dvguzman.com/DavidGC026/Subsonic-movil.git
cd Subsonic-movil
npm install
npm run android
```

El proyecto utiliza un cliente de desarrollo de Expo porque integra módulos nativos. Expo Go no incluye todas las capacidades necesarias, como reproducción avanzada, widgets, ecualización, alarmas y descargas en segundo plano.

Otros comandos disponibles:

```bash
npm start          # Inicia Expo con el cliente de desarrollo
npm run ios        # Ejecuta el proyecto nativo en iOS
npm run web        # Inicia la versión web
npm run prebuild   # Regenera los proyectos nativos
```

## Configuración del servidor

1. Abre la aplicación.
2. Entra en **Configuración del servidor**.
3. Indica la URL, el usuario y la contraseña de tu servidor.
4. Activa la autenticación heredada únicamente si tu servidor la necesita.
5. Prueba la conexión y guarda la configuración.

Ejemplos de URL:

```text
https://musica.example.com
http://192.168.1.100:4533
```

## Estructura del proyecto

```text
.
├── android/                 # Aplicación y módulos nativos de Android
├── docs/                    # Arquitectura y documentación técnica
├── playlist-cloud/          # Servicio auxiliar para sincronización
├── scripts/                 # Ajustes aplicados durante la instalación
├── src/
│   ├── api/                 # Clientes de la API Subsonic
│   ├── components/          # Reproductor, modales y componentes visuales
│   ├── hooks/               # Hooks reutilizables
│   ├── navigation/          # Navegación de la aplicación
│   ├── screens/             # Pantallas móviles y de TV
│   ├── services/            # Audio, letras, AutoEQ, descargas y configuración
│   ├── store/               # Estado persistente con Zustand
│   ├── types/               # Tipos compartidos
│   └── utils/               # Utilidades y validaciones
├── App.tsx                  # Punto de entrada
├── app.json                 # Configuración de Expo
└── package.json             # Dependencias y scripts
```

La documentación detallada se encuentra en [`docs/`](docs/README.md), incluyendo:

- arquitectura general;
- alarmas y reproducción en segundo plano;
- descargas;
- ecualizador y efectos;
- widgets;
- [resumen anual y juego de playlists](docs/RESUMEN-ANUAL-Y-GUSANITO.md);
- seguridad y memoria.

## Tecnologías principales

- [React Native](https://reactnative.dev/)
- [Expo](https://expo.dev/)
- [TypeScript](https://www.typescriptlang.org/)
- [Zustand](https://github.com/pmndrs/zustand)
- [React Navigation](https://reactnavigation.org/)
- [React Native Track Player](https://rntp.dev/)

## Contribuir

1. Crea una rama para el cambio.
2. Mantén los commits enfocados y descriptivos.
3. Verifica la aplicación en Android y, cuando corresponda, los módulos nativos.
4. Abre un pull request explicando el propósito y las pruebas realizadas.

## Licencia

Este proyecto se distribuye bajo la licencia MIT. Consulta [LICENSE](LICENSE) para conocer los términos.

## Agradecimientos

- A los proyectos que mantienen viva la API Subsonic y el ecosistema de música autohospedada.
- A la comunidad de [Navidrome](https://www.navidrome.org/).
- A [AutoEQ](https://github.com/jaakkopasanen/AutoEq) por su trabajo con perfiles de auriculares.
- A [Ionicons](https://ionicons.com/) por los iconos.
