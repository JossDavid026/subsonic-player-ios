# Separación offline de stems

## SCNet

Copyright © 2024 starrytong. El código y los pesos de SCNet y SCNet-large
se rigen por la licencia MIT. El 17 de julio de 2026, el autor amplió la
confirmación a las conversiones ONNX con atribución. Evidencia del autor.
[SCNet issue #35](https://github.com/starrytong/SCNet/issues/35#issuecomment-4999873539)

`scnet.int8.onnx` es el export de `@audio/neural-separate` 0.7.1
(publicado por audiojs, MIT), 12 900 277 bytes. Revisión del modelo
`e71bcdb42bce1d62b7fae25ba90fcbcf90f73f46`.
SHA-256 `98228931494151762a1c4ab1ec7899a894b1f81fd4a509921a9d2f9bacc50845`.
Checkpoint original `scnet_checkpoint_musdb18.ckpt` de SCNet, distribuido
por Roman Solovyev en Music-Source-Separation-Training, release `v.1.0.6`.
[Tarjeta fijada](https://huggingface.co/audiojs/scnet/blob/e71bcdb42bce1d62b7fae25ba90fcbcf90f73f46/README.md) · [Paquete 0.7.1](https://registry.npmjs.org/@audio%2fneural-separate/0.7.1)

Weinan Tong, Jiaxu Zhu, Chen Jun, Kang Jiang, Tao Li, Zhiyong Wu y Helen
Meng, *SCNet: Sparse Compression Network for Music Source Separation*,
ICASSP 2024. Consulta la ficha para el contrato STFT y la procedencia
MUSDB18-HQ. [Artículo](https://arxiv.org/abs/2401.13276)

[Aviso MIT de SCNet](SCNet-LICENSE.txt) · [Aviso MIT de audiojs](Audiojs-LICENSE.txt)

## Runtime

ONNX Runtime Android 1.23.2 se distribuye bajo MIT con avisos de terceros.
El puente Rust usa `ort` 2.0.0-rc.11 (MIT o Apache-2.0), con XNNPACK y
kernels CPU de respaldo en el mismo runtime.
[AAR en Maven Central](https://central.sonatype.com/artifact/com.microsoft.onnxruntime/onnxruntime-android/1.23.2) · [Crate ort](https://docs.rs/ort/2.0.0-rc.11/ort/)

[MIT de ONNX Runtime](ONNX-Runtime-LICENSE.txt) · [Avisos de terceros](ONNX-Runtime-ThirdPartyNotices.txt)

## Planes alternativos y exclusiones

- **Plan B**, UVR-MDX-NET-Voc_FT del equipo de Ultimate Vocal Remover,
  separa voz e instrumental. El README compromete a quien use los modelos
  en terceros a acreditar a UVR y a sus desarrolladores conforme a MIT.
  Crédito previsto a Anjok07, aufr33 y al equipo de UVR. La evidencia es
  el README del proyecto. El repositorio de pesos no trae una licencia
  por archivo. [README de UVR fijado, sección License](https://github.com/Anjok07/ultimatevocalremovergui/blob/a5f88453bfb2b38b05a965bcf67727243e0cbf19/README.md#license)
- **Plan C**, Open-Unmix `umxhq`, pesos MIT según su publicación de
  referencia. `umxl` queda excluido por CC BY-NC-SA 4.0.
  [Open-Unmix](https://sigsep.github.io/open-unmix/)
- **Demucs** queda excluido porque el autor restringió los pesos a fines
  científicos. [Discusión #327](https://github.com/facebookresearch/demucs/issues/327)
- **viperx y MDX23C** quedan excluidos por la falta de permiso explícito
  para redistribuir sus checkpoints.
- **Mel-Band RoFormer Kim** queda excluido por el tamaño del artefacto,
  aproximadamente 435–464 MB en ONNX fp16.
