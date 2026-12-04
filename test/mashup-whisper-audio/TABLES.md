### Reconocimiento y recursos

| Caso | Audio (s) | WER o palabras falsas/no anotadas Linux | WER o palabras falsas/no anotadas Android | Linux tiempo / CPU / RSS | Android tiempo / CPU / RSS |
|---|---:|---:|---:|---:|---:|
| Locución inglesa JFK | 11.00 | 0.00% | 0.00% | 2.22 / 4.21 / 129.2 | 4.39 / 8.46 / 128.5 |
| Locución inglesa a 1.45× | 7.60 | 0.00% | 0.00% | 1.43 / 2.72 / 128.7 | 7.20 / 13.96 / 128.1 |
| Locución española, seis lecturas | 42.31 | 43.55% | 54.84% | 4.87 / 9.38 / 153.0 | 11.03 / 21.31 / 158.5 |
| Locución española con filtro y eco | 42.67 | 250.00% | 404.84% | 9.24 / 17.72 / 223.7 | 18.46 / 35.10 / 169.2 |
| Voces simultáneas EN y ES, objetivo EN | 11.00 | 81.82% | 668.18% | 1.32 / 2.52 / 129.4 | 19.23 / 36.77 / 132.6 |
| Conteo natural inglés, Apollo 8 | 16.30 | 21.74% | 26.09% | 1.66 / 3.16 / 130.2 | 8.05 / 14.99 / 129.6 |
| Conteo ascendente español editado | 8.00 | 0.00% | 0.00% | 1.04 / 2.00 / 130.9 | 4.15 / 8.04 / 128.1 |
| Conteo descendente español editado | 8.00 | 0.00% | 0.00% | 0.96 / 1.84 / 132.1 | 4.17 / 8.07 / 128.1 |
| Silencio | 28.00 | 0 palabras | 0 palabras | 1.14 / 2.13 / 131.6 | 4.26 / 8.23 / 131.0 |
| Instrumental | 78.26 | 0 palabras | 0 palabras | 3.31 / 6.38 / 142.9 | 17.90 / 35.03 / 153.7 |
| Ruido de lanzamiento, prueba de estrés | 24.01 | 110 palabras | 154 palabras | 4.40 / 8.38 / 131.6 | 37.60 / 71.22 / 137.5 |
| Canto inglés, U.S. Navy | 88.11 | 17.28% | 33.33% | 5.53 / 10.71 / 174.9 | 27.04 / 44.17 / 184.7 |
| Canto inglés, Embers | 242.56 | 100.00% | 100.00% | 14.08 / 27.40 / 226.8 | 60.45 / 108.67 / 208.9 |
| Canto español con números, Baila | 210.48 | 61.35% | 62.06% | 18.52 / 35.79 / 249.3 | 82.17 / 158.23 / 249.1 |
| Rap inglés, Crowdpleaser | 192.80 | 56.81% | 32.44% | 21.78 / 41.52 / 248.3 | 75.96 / 145.01 / 246.5 |
| Canto polifónico español, Besando Sapos | 250.53 | 83.33% | 83.33% | 20.53 / 39.85 / 256.6 | 87.00 / 155.65 / 254.6 |
| Canto electrónico polifónico español, Pensando en ti | 218.97 | 76.47% | 80.39% | 16.59 / 31.93 / 240.4 | 50.50 / 97.78 / 230.2 |

Los recursos se expresan en segundos de reloj, segundos de CPU y MiB de RSS pico por proceso, en ese orden.

### Tiempo de palabra y frases repetidas

| Caso | Linux palabras cronometradas, mediana inicio/fin, inicios a ±250 ms | Android palabras cronometradas, mediana inicio/fin, inicios a ±250 ms | Linux repeticiones | Android repeticiones |
|---|---|---|---|---|
| Conteo ascendente español editado | 5/5 · 7/47 ms · 100% | 5/5 · 493/324 ms · 40% | — | — |
| Conteo descendente español editado | 4/5 · 103/7 ms · 100% | 5/5 · 112/8 ms · 80% | — | — |
| Canto inglés, Embers | 0/189 | 0/189 | 0/14 · 0 adicionales · 0 sin tiempo | 0/14 · 0 adicionales · 0 sin tiempo |
| Canto español con números, Baila | 113/282 · 263/283 ms · 47% | 110/282 · 453/408 ms · 26% | 0/12 · 0 adicionales · 0 sin tiempo | 0/12 · 0 adicionales · 0 sin tiempo |
| Rap inglés, Crowdpleaser | 350/521 · 567/578 ms · 25% | 360/521 · 99/116 ms · 79% | 4/40 · 10 adicionales · 10 sin tiempo | 8/40 · 0 adicionales · 0 sin tiempo |
| Canto polifónico español, Besando Sapos | 56/228 · 307/226 ms · 43% | 96/228 · 1463/1413 ms · 23% | 0/22 · 0 adicionales · 0 sin tiempo | 1/22 · 5 adicionales · 0 sin tiempo |
| Canto electrónico polifónico español, Pensando en ti | 51/204 · 252/215 ms · 49% | 43/204 · 335/321 ms · 42% | 1/24 · 0 adicionales · 0 sin tiempo | 1/24 · 0 adicionales · 0 sin tiempo |

### Conteos y confianza textual

| Plataforma | Caso | Secuencias numéricas consecutivas reconocidas (mínimo tres números) |
|---|---|---|
| Linux | Conteo natural inglés, Apollo 8 | 15→14→13→12→11→10→9; 3→2→1→0 |
| Linux | Conteo ascendente español editado | 1→2→3→4→5 |
| Linux | Conteo descendente español editado | 5→4→3→2→1 |
| Linux | Canto español con números, Baila | ninguna |
| Linux | Instrumental | ninguna |
| Linux | Silencio | ninguna |
| Android | Conteo natural inglés, Apollo 8 | 15→14→13→12→11→10→9; 3→2→1→0 |
| Android | Conteo ascendente español editado | 1→2→3→4→5 |
| Android | Conteo descendente español editado | 5→4→3→2→1 |
| Android | Canto español con números, Baila | ninguna |
| Android | Instrumental | ninguna |
| Android | Silencio | ninguna |

| Plataforma | Probabilidad mínima de los tokens de una palabra | Coincidencias textuales / palabras emitidas |
|---|---|---:|
| Linux | 0-.50 | 96/299 (32.1%) |
| Linux | .50-.75 | 88/158 (55.7%) |
| Linux | .75-.90 | 69/138 (50.0%) |
| Linux | .90-1 | 343/665 (51.6%) |
| Android | 0-.50 | 97/325 (29.8%) |
| Android | .50-.75 | 81/144 (56.2%) |
| Android | .75-.90 | 105/170 (61.8%) |
| Android | .90-1 | 350/516 (67.8%) |

### Canciones completas y factor de tiempo real

| Plataforma | Canciones Jamendo medidas | RTF (mín.–máx.) | Tiempo mediano estimado de 180 s | Tiempo real observado | CPU s por s de audio |
|---|---:|---:|---:|---:|---:|
| Linux | 5 | 0.058–0.113 | 14.7 s | 14.1–21.8 s | 0.113–0.215 |
| Android | 5 | 0.231–0.394 | 62.5 s | 50.5–87.0 s | 0.447–0.752 |

### Corrida linux-t3-auto-greedy-1

| Caso | Idioma anunciado | WER | RTF | Tiempo / CPU / RSS | Punto DTW, mediana de inicio |
|---|---|---:|---:|---:|---:|
| baila_window | es | 59.46% | 0.055 | 1.27 / 3.57 / 106.1 | — |
| embers_window | en | 100.00% | 0.049 | 1.26 / 3.55 / 106.8 | — |
| Locución inglesa JFK | en | 0.00% | 0.143 | 1.58 / 4.55 / 103.9 | — |
| Locución española, seis lecturas | es | 45.16% | 0.049 | 2.07 / 5.76 / 109.2 | — |

### Corrida linux-t3-dtw-nfa-greedy-1

| Caso | Idioma anunciado | WER | RTF | Tiempo / CPU / RSS | Punto DTW, mediana de inicio |
|---|---|---:|---:|---:|---:|
| baila_window | es | 59.46% | 0.045 | 1.04 / 2.88 / 211.8 | 253 ms (18 palabras) |
| embers_window | en | 100.00% | 0.038 | 1.00 / 2.77 / 194.7 | — |

### Corrida linux-t3-greedy-1

| Caso | Idioma anunciado | WER | RTF | Tiempo / CPU / RSS | Punto DTW, mediana de inicio |
|---|---|---:|---:|---:|---:|
| baila_window | es | 59.46% | 0.032 | 0.73 / 1.95 / 105.7 | — |
| embers_window | en | 100.00% | 0.029 | 0.75 / 2.02 / 106.4 | — |

### Corrida linux-t3-nfa-greedy-1

| Caso | Idioma anunciado | WER | RTF | Tiempo / CPU / RSS | Punto DTW, mediana de inicio |
|---|---|---:|---:|---:|---:|
| baila_window | es | 59.46% | 0.041 | 0.94 / 2.58 / 173.8 | — |
| embers_window | en | 100.00% | 0.037 | 0.96 / 2.64 / 176.4 | — |
