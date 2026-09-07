; Marvelous NSIS installer hooks -- the Windows shell integration that Tauri's
; bundler does not cover.
;
; WHY THIS FILE EXISTS, AND WHY THE REASONING IS HERE
;
; tauri.conf.json is JSON and cannot carry a comment, so the decisions behind
; the association set live here, next to the code that acts on them.
;
; Tauri's bundle.fileAssociations produces APP_ASSOCIATE calls, and
; APP_ASSOCIATE writes the LEGACY DEFAULT -- Software\Classes\.<ext> -- for
; every extension it is given. On Windows 8+ that default is overridden by
; UserChoice, whose hash is bound to (extension, ProgID, user SID) precisely so
; that installers cannot forge it. So for an extension somebody else already
; holds, the legacy default is dead letter, and dead letter with a sharp edge:
; a feature update that resets UserChoice promotes it, and a markdown editor
; silently becomes the handler for .txt.
;
; The config therefore lists ONLY the extensions measured as unowned and
; legitimately claimable -- md, markdown, yaml, yml, toml. Everything else this
; app can open is registered HERE as open-with-only: a ProgID and an
; OpenWithProgids entry, never a default. That covers .json (deliberately
; released -- this user base has VS Code and the type should be contested, not
; claimed) and .txt / .pdf / .html / .htm (measured as held by Notepad AppX,
; Edge and Chrome).
;
; Nothing in this file goes near UserChoice. Registration, Capabilities and
; letting the user choose in Settings are the entire legal surface.

!define MV_CAPKEY "Software\${PRODUCTNAME}\Capabilities"

; A ProgID for a type we can open but do NOT claim. Same shape APP_ASSOCIATE
; writes, minus the one line that sets Software\Classes\.<ext> -- which is the
; whole difference between "we can open this" and "we own this".
!macro MV_PROGID PROGID DESCRIPTION
  WriteRegStr SHCTX "Software\Classes\${PROGID}" "" "${DESCRIPTION}"
  WriteRegStr SHCTX "Software\Classes\${PROGID}\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr SHCTX "Software\Classes\${PROGID}\shell" "" "open"
  WriteRegStr SHCTX "Software\Classes\${PROGID}\shell\open" "" "Open with ${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\${PROGID}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
!macroend

; Additive and idempotent: an empty-named value under OpenWithProgids is what
; puts an app in the Open-with list and in "Choose another app". It never
; competes for the default, so it is safe on a contested extension.
!macro MV_OPENWITH EXT PROGID
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${PROGID}" ""
!macroend

!macro MV_CAPTYPE EXT PROGID
  WriteRegStr SHCTX "${MV_CAPKEY}\FileAssociations" ".${EXT}" "${PROGID}"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Runs AFTER the generated APP_ASSOCIATE block, so everything below either
  ; adds to what Tauri wrote or corrects it -- never races it.

  ; -- Open-with for the types we DO claim. Tauri wrote their ProgIDs and their
  ; defaults but not this, which is why Marvelous was missing from the .md
  ; Open-with list on a machine where it was already the .md default.
  !insertmacro MV_OPENWITH "md"       "Marvelous.Markdown"
  !insertmacro MV_OPENWITH "markdown" "Marvelous.Markdown"
  !insertmacro MV_OPENWITH "yaml"     "Marvelous.YAML"
  !insertmacro MV_OPENWITH "yml"      "Marvelous.YAML"
  !insertmacro MV_OPENWITH "toml"     "Marvelous.TOML"

  ; -- Types we can open but do not claim. Tauri no longer emits these at all,
  ; so the ProgID has to be written here before it can be offered.
  !insertmacro MV_PROGID "Marvelous.JSON" "JSON Document"
  !insertmacro MV_OPENWITH "json" "Marvelous.JSON"
  !insertmacro MV_PROGID "Marvelous.Text" "Text Document"
  !insertmacro MV_OPENWITH "txt"  "Marvelous.Text"
  !insertmacro MV_PROGID "Marvelous.PDF" "PDF Document"
  !insertmacro MV_OPENWITH "pdf"  "Marvelous.PDF"
  !insertmacro MV_PROGID "Marvelous.HTML" "HTML Document"
  !insertmacro MV_OPENWITH "html" "Marvelous.HTML"
  !insertmacro MV_OPENWITH "htm"  "Marvelous.HTML"

  ; -- A markdown file should not wear the application's tile.
  WriteRegStr SHCTX "Software\Classes\Marvelous.Markdown\DefaultIcon" "" "$INSTDIR\markdown-document.ico"

  ; -- Explorer's New submenu. NullFile means "create an empty file"; an empty
  ; .md is valid markdown, so no template needs shipping. The menu label comes
  ; from the extension's default ProgID description, already "Markdown
  ; Document". This slot is per-extension and unowned -- Microsoft never gated
  ; it, because it is not a default-handler question.
  WriteRegStr SHCTX "Software\Classes\.md\ShellNew" "NullFile" ""

  ; -- Capabilities + RegisteredApplications. Without these two keys Marvelous
  ; does not appear in Settings > Default apps at all, and so cannot be made a
  ; handler through any route the OS actually sanctions. This is the supported
  ; answer to everything UserChoice forbids.
  ;
  ; All ten extensions are declared, including the released ones: Capabilities
  ; states what the app CAN open and leaves the choosing to the user, which is
  ; exactly the posture the released types are meant to be in.
  WriteRegStr SHCTX "${MV_CAPKEY}" "ApplicationName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${MV_CAPKEY}" "ApplicationDescription" "Markdown reader and editor with git-aware version history."
  WriteRegStr SHCTX "${MV_CAPKEY}" "ApplicationIcon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  !insertmacro MV_CAPTYPE "md"       "Marvelous.Markdown"
  !insertmacro MV_CAPTYPE "markdown" "Marvelous.Markdown"
  !insertmacro MV_CAPTYPE "yaml"     "Marvelous.YAML"
  !insertmacro MV_CAPTYPE "yml"      "Marvelous.YAML"
  !insertmacro MV_CAPTYPE "toml"     "Marvelous.TOML"
  !insertmacro MV_CAPTYPE "json"     "Marvelous.JSON"
  !insertmacro MV_CAPTYPE "txt"      "Marvelous.Text"
  !insertmacro MV_CAPTYPE "pdf"      "Marvelous.PDF"
  !insertmacro MV_CAPTYPE "html"     "Marvelous.HTML"
  !insertmacro MV_CAPTYPE "htm"      "Marvelous.HTML"
  WriteRegStr SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}" "${MV_CAPKEY}"

  ; Icons and the Open-with list are cached; without this the new document icon
  ; does not appear until Explorer is restarted. SHCNE_ASSOCCHANGED.
  System::Call "shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Removes exactly what the hook above wrote, and nothing else. The generated
  ; uninstaller has already restored the defaults it backed up for the five
  ; claimed extensions and deleted their ProgIDs; this deliberately does NOT
  ; touch a _backup value, because on an upgrade the old uninstaller runs first
  ; and a second restore would write a stale value over a good one.
  DeleteRegValue SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}"
  DeleteRegKey SHCTX "${MV_CAPKEY}"
  ; NOT DeleteRegKey on the parent: the registry is case-insensitive, so
  ; Software\Marvelous and Tauri's own Software\marvelous manufacturer key are
  ; THE SAME KEY. /ifempty removes it only once nothing else lives under it.
  DeleteRegKey /ifempty SHCTX "Software\${PRODUCTNAME}"

  DeleteRegKey SHCTX "Software\Classes\.md\ShellNew"

  DeleteRegValue SHCTX "Software\Classes\.md\OpenWithProgids"       "Marvelous.Markdown"
  DeleteRegValue SHCTX "Software\Classes\.markdown\OpenWithProgids" "Marvelous.Markdown"
  DeleteRegValue SHCTX "Software\Classes\.yaml\OpenWithProgids"     "Marvelous.YAML"
  DeleteRegValue SHCTX "Software\Classes\.yml\OpenWithProgids"      "Marvelous.YAML"
  DeleteRegValue SHCTX "Software\Classes\.toml\OpenWithProgids"     "Marvelous.TOML"
  DeleteRegValue SHCTX "Software\Classes\.json\OpenWithProgids"     "Marvelous.JSON"
  DeleteRegValue SHCTX "Software\Classes\.txt\OpenWithProgids"      "Marvelous.Text"
  DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids"      "Marvelous.PDF"
  DeleteRegValue SHCTX "Software\Classes\.html\OpenWithProgids"     "Marvelous.HTML"
  DeleteRegValue SHCTX "Software\Classes\.htm\OpenWithProgids"      "Marvelous.HTML"

  ; The four ProgIDs this hook created. The five Tauri created are its own to
  ; remove, and it does.
  DeleteRegKey SHCTX "Software\Classes\Marvelous.JSON"
  DeleteRegKey SHCTX "Software\Classes\Marvelous.Text"
  DeleteRegKey SHCTX "Software\Classes\Marvelous.PDF"
  DeleteRegKey SHCTX "Software\Classes\Marvelous.HTML"

  System::Call "shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)"
!macroend
