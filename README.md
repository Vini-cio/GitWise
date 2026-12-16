# GitWise

Cliente git visual, libre y gratuito, inspirado en GitKraken. Sirve para gestionar repositorios, ver el historial como grafo, preparar cambios, resolver conflictos y trabajar con Git Flow sin tocar la terminal.

![GitWise: grafo de commits, ramas y cambios pendientes](docs/screenshots/repo-oscuro.png)

## Capturas

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/conflicto.png" alt="Resolver conflictos"><br><b>Resolver conflictos</b>: eliges bloques de cada rama y editas el resultado.</td>
    <td width="50%"><img src="docs/screenshots/rebase.png" alt="Rebase interactivo"><br><b>Rebase interactivo</b>: arrastra para reordenar y elige pick, reword, squash, fixup o drop.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/diff.png" alt="Diff de un commit"><br><b>Diffs</b> en línea o lado a lado, de cualquier commit o de tus cambios.</td>
    <td><img src="docs/screenshots/blame.png" alt="Blame de un archivo"><br><b>Blame</b>: quién cambió cada línea; clic para ir a su commit.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/paleta.png" alt="Paleta de comandos"><br><b>Paleta de comandos</b> (⌘K / Ctrl+K) para cualquier acción, rama o repositorio.</td>
    <td><img src="docs/screenshots/repo-claro.png" alt="Tema claro"><br><b>Tema claro</b>, además del oscuro y el del sistema.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/espacio-de-trabajo.png" alt="Espacio de trabajo"><br><b>Espacios de trabajo</b>: el estado de varios repos de un vistazo, con fetch y pull de todos a la vez.</td>
    <td><img src="docs/screenshots/worktrees.png" alt="Worktrees"><br><b>Worktrees</b>: varias ramas abiertas a la vez, cada una en su carpeta.</td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="docs/screenshots/bienvenida.png" alt="Pantalla de bienvenida" width="60%"><br><b>Bienvenida</b> con espacios de trabajo y repositorios recientes.</td>
  </tr>
</table>

## Funciones

- **Repositorios**: abrir, clonar (con progreso), crear (`git init`) y lista de recientes.
- **Grafo de commits**: carriles de colores, merges, etiquetas de ramas locales, remotas y tags, y fila `WIP` con los cambios pendientes.
- **Cambios y commit**: archivos sin preparar y preparados, preparar o descartar por archivo o por **hunk**, commit, amend y ⌘/Ctrl+Enter.
- **Diffs**: vista en línea o lado a lado, tanto de cambios locales como de cualquier commit.
- **Ramas**: checkout con doble clic, crear, renombrar, borrar (también en el remoto), merge (normal, `--no-ff`, squash) y rebase.
- **Commits**: cherry-pick, revert, reset (soft, mixed, hard), crear rama o tag, checkout en HEAD separado y copiar SHA.
- **Remotos**: fetch, pull (con merge o rebase: clic derecho en Pull), push (crea el upstream si falta, con `--force-with-lease` opcional) y añadir remoto.
- **Stash**: guardar (con archivos nuevos), aplicar, pop, borrar y ver su contenido.
- **Resolver conflictos**: editor visual con la rama actual (A), la entrante (B) y el resultado editable. También se puede quedarse con un lado entero. Detecta merge, rebase, cherry-pick o revert en curso y ofrece continuar o abortar.
- **Git Flow** (sin necesitar la extensión): inicializar, iniciar y finalizar `feature/`, `release/` y `hotfix/`.
- **Deshacer / rehacer** (⌘Z / ⇧⌘Z): commits, amend, checkout, crear/borrar/renombrar ramas y tags, merge, cherry-pick, revert, reset, pull y rebase.
- **Rebase interactivo** visual: reordenar arrastrando y elegir pick, reword, squash, fixup o drop.
- **Historial y blame** de cualquier archivo, siguiendo renombrados.
- **Búsqueda de commits** (⌘F) por mensaje, autor o SHA.
- **Pestañas** con varios repositorios abiertos; se restauran al volver a abrir la app.
- **Paleta de comandos** (⌘K / Ctrl+K) con todas las acciones, ramas y repos recientes.
- **Pull requests de GitHub** mediante [GitHub CLI](https://cli.github.com/) (`gh`): listar, checkout, abrir y crear.
- **Submódulos**: ver su estado, inicializarlos/actualizarlos y abrirlos como repositorio.
- **Perfil de git** (nombre y email, global o por repositorio), **fetch automático** y **tema claro/oscuro**.
- **Worktrees**: varias ramas abiertas a la vez, cada una en su carpeta y en su pestaña.
- **Espacios de trabajo**: agrupa repositorios para ver su estado de un vistazo y hacer fetch o pull de todos a la vez.
- **Git LFS**: ver qué tipos de archivo se guardan con LFS, seguir otros nuevos y descargar los que falten (requiere [git-lfs](https://git-lfs.com)).

## Descargas

Los instaladores para Windows (`.exe`), macOS (`.zip`, Apple Silicon) y Linux (`.deb` y `.zip`) están en [Releases](https://github.com/Vini-cio/GitWise/releases). Aún no están firmados: en macOS, ábrela la primera vez con clic derecho → Abrir; en Windows, si sale SmartScreen, "Más información" → "Ejecutar de todas formas".

## Requisitos

- [Git](https://git-scm.com/) instalado y en el `PATH`.
- Node.js 22.12 o superior.
- Opcional: [GitHub CLI](https://cli.github.com/) con sesión iniciada (`gh auth login`) para ver y crear pull requests.

## Desarrollo

```bash
npm install
npm start          # abre la app
npm run make       # genera instaladores en out/make
```

Para publicar una versión, crea y sube un tag `vX.Y.Z` (por ejemplo `git tag v1.1.0 && git push origin v1.1.0`). GitHub Actions genera los instaladores de los tres sistemas con esa versión y los adjunta a una release nueva.

Las credenciales de los remotos las gestiona git (Keychain en macOS, Git Credential Manager en Windows, claves SSH). GitWise nunca pide contraseñas: si faltan credenciales, la operación falla con el mensaje de git.

## Estructura

```
app/
  main.js          proceso principal: ventana, menú, IPC
  git.js           envoltorio de git (execFile, sin shell)
  preload.js       puente seguro (contextIsolation) hacia la interfaz
  views/index.html
  renderer/        interfaz: app.js, graph.js, diff.js, conflict.js, history.js,
                   rebase.js, palette.js, undo.js, settings.js, lfs.js, worktrees.js,
                   workspaces.js, icons.js, util.js
  styles.css
```
