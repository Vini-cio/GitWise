# GitWise

Cliente git visual, libre y gratuito, inspirado en GitKraken. Sirve para gestionar repositorios, ver el historial como grafo, preparar cambios, resolver conflictos y trabajar con Git Flow sin tocar la terminal.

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

## Requisitos

- [Git](https://git-scm.com/) instalado y en el `PATH`.
- Node.js 18 o superior.

## Desarrollo

```bash
npm install
npm start          # abre la app
npm run make       # genera instaladores en out/make
```

Las credenciales de los remotos las gestiona git (Keychain en macOS, Git Credential Manager en Windows, claves SSH). GitWise nunca pide contraseñas: si faltan credenciales, la operación falla con el mensaje de git.

## Estructura

```
app/
  main.js          proceso principal: ventana, menú, IPC
  git.js           envoltorio de git (execFile, sin shell)
  preload.js       puente seguro (contextIsolation) hacia la interfaz
  views/index.html
  renderer/        interfaz: app.js, graph.js, diff.js, conflict.js, util.js
  styles.css
```
