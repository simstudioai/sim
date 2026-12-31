# pptx-renderer

The PowerPoint preview code in this folder is ported from
[pptx-renderer](https://github.com/aiden0z/pptx-renderer) by aiden0z, which is
licensed under the [Apache License, Version 2.0](https://github.com/aiden0z/pptx-renderer/blob/main/LICENSE).

The files have been modified for Sim: reorganized into this folder layout,
renamed to the repo's conventions, and changed in rendering, layout, zoom and
error handling. See the git history of this folder for the changes.

The port predates the upstream project's bundled third-party components
(`mtx-decompressor`, the generated ECMA-376 geometry subset); none of that code
is included here.
