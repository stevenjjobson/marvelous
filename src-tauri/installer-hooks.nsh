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

; The prefix of every file-type name this installer writes. Another app built
; from this code that installs beside this one defines its own MV_P before
; including this file; with one shared name, the last installed would take
; over the other's "Open with" entries.
!ifndef MV_P
  !define MV_P "Marvelous"
!endif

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

; Let go of a legacy default this app used to claim.
;
; Dropping an extension from bundle.fileAssociations stops the installer
; WRITING the claim; it does not remove one already on disk. An upgrade over an
; install that claimed .txt therefore leaves .txt claimed forever -- measured,
; not theorised: after the first build of this change, .json/.txt/.pdf/.html
; still resolved to Marvelous in HKCR. The claim has to be actively released.
;
; Guarded three ways so it is safe to run on any machine, every time:
;   - acts ONLY when the current default is still OUR ProgID, so it can never
;     touch a default that belongs to someone else, and is a no-op on a clean
;     machine and on every reinstall after the first;
;   - restores the backup APP_ASSOCIATE saved when it took the extension;
;   - deletes the value outright when that backup is empty or is our own
;     ProgID. Empty is the common case and it matters: .txt and .pdf had NO
;     legacy default here before Marvelous took them, so writing "" back would
;     leave an empty default rather than an absent one.
!macro MV_RELEASE EXT PROGID
  Push $R7
  Push $R8
  ReadRegStr $R7 SHCTX "Software\Classes\.${EXT}" ""
  ${If} $R7 == "${PROGID}"
    ReadRegStr $R8 SHCTX "Software\Classes\.${EXT}" "${PROGID}_backup"
    ${If} $R8 == ""
    ${OrIf} $R8 == "${PROGID}"
      DeleteRegValue SHCTX "Software\Classes\.${EXT}" ""
    ${Else}
      WriteRegStr SHCTX "Software\Classes\.${EXT}" "" "$R8"
    ${EndIf}
    ; The backup described a claim that no longer exists; leaving it behind
    ; would let a later run misread which state this extension is in.
    DeleteRegValue SHCTX "Software\Classes\.${EXT}" "${PROGID}_backup"
  ${EndIf}
  Pop $R8
  Pop $R7
!macroend

; Uninstall-time counterpart to MV_RELEASE, for a type we DID claim.
;
; APP_UNASSOCIATE restores whatever APP_ASSOCIATE backed up. But APP_ASSOCIATE
; backs up the CURRENT default on every install, so the second install onto the
; same machine backs up OUR ProgID as its own backup -- and the uninstaller then
; faithfully restores a value naming the ProgID it is about to delete. Measured
; after a real uninstall: .md, .markdown, .yaml, .yml and .toml were all left
; pointing at ProgIDs that no longer existed, with no UserChoice to fall back
; on, so .md became a dead file type.
;
; MV_RELEASE already recognises that self-referential case and deletes the value
; instead of writing it back; it is simply never reached unless invoked here,
; AFTER APP_UNASSOCIATE has had its say. A genuine prior default (md_auto_file)
; is restored by APP_UNASSOCIATE and left alone, because the guard only fires
; when the current default is still ours.
!macro MV_UNCLAIM EXT PROGID
  !insertmacro MV_RELEASE "${EXT}" "${PROGID}"
  ; MV_RELEASE only clears the backup on the branches it takes. Once the app is
  ; uninstalled, a Marvelous-namespaced backup value is residue either way.
  DeleteRegValue SHCTX "Software\Classes\.${EXT}" "${PROGID}_backup"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Runs AFTER the generated APP_ASSOCIATE block, so everything below either
  ; adds to what Tauri wrote or corrects it -- never races it.

  ; -- Open-with for the types we DO claim. Tauri wrote their ProgIDs and their
  ; defaults but not this, which is why Marvelous was missing from the .md
  ; Open-with list on a machine where it was already the .md default.
  !insertmacro MV_OPENWITH "md"       "${MV_P}.Markdown"
  !insertmacro MV_OPENWITH "markdown" "${MV_P}.Markdown"
  !insertmacro MV_OPENWITH "yaml"     "${MV_P}.YAML"
  !insertmacro MV_OPENWITH "yml"      "${MV_P}.YAML"
  !insertmacro MV_OPENWITH "toml"     "${MV_P}.TOML"

  ; -- Types we can open but do not claim. Two halves: give back any legacy
  ; default a previous version of this installer took, then register the ProgID
  ; and offer it in Open-with. Tauri no longer emits either half for these.
  !insertmacro MV_RELEASE "json" "${MV_P}.JSON"
  !insertmacro MV_RELEASE "txt"  "${MV_P}.Text"
  !insertmacro MV_RELEASE "pdf"  "${MV_P}.PDF"
  !insertmacro MV_RELEASE "html" "${MV_P}.HTML"
  !insertmacro MV_RELEASE "htm"  "${MV_P}.HTML"

  !insertmacro MV_PROGID "${MV_P}.JSON" "JSON Document"
  !insertmacro MV_OPENWITH "json" "${MV_P}.JSON"
  !insertmacro MV_PROGID "${MV_P}.Text" "Text Document"
  !insertmacro MV_OPENWITH "txt"  "${MV_P}.Text"
  !insertmacro MV_PROGID "${MV_P}.PDF" "PDF Document"
  !insertmacro MV_OPENWITH "pdf"  "${MV_P}.PDF"
  !insertmacro MV_PROGID "${MV_P}.HTML" "HTML Document"
  !insertmacro MV_OPENWITH "html" "${MV_P}.HTML"
  !insertmacro MV_OPENWITH "htm"  "${MV_P}.HTML"

  ; -- A markdown file should not wear the application's tile.
  WriteRegStr SHCTX "Software\Classes\${MV_P}.Markdown\DefaultIcon" "" "$INSTDIR\markdown-document.ico"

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
  !insertmacro MV_CAPTYPE "md"       "${MV_P}.Markdown"
  !insertmacro MV_CAPTYPE "markdown" "${MV_P}.Markdown"
  !insertmacro MV_CAPTYPE "yaml"     "${MV_P}.YAML"
  !insertmacro MV_CAPTYPE "yml"      "${MV_P}.YAML"
  !insertmacro MV_CAPTYPE "toml"     "${MV_P}.TOML"
  !insertmacro MV_CAPTYPE "json"     "${MV_P}.JSON"
  !insertmacro MV_CAPTYPE "txt"      "${MV_P}.Text"
  !insertmacro MV_CAPTYPE "pdf"      "${MV_P}.PDF"
  !insertmacro MV_CAPTYPE "html"     "${MV_P}.HTML"
  !insertmacro MV_CAPTYPE "htm"      "${MV_P}.HTML"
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

  ; Hand back the five we DID claim. Runs after the generated APP_UNASSOCIATE
  ; block, so it corrects the self-referential restore described on MV_UNCLAIM
  ; rather than racing it. Leaving an extension pointing at a ProgID that was
  ; just deleted is worse than never having claimed it.
  !insertmacro MV_UNCLAIM "md"       "${MV_P}.Markdown"
  !insertmacro MV_UNCLAIM "markdown" "${MV_P}.Markdown"
  !insertmacro MV_UNCLAIM "yaml"     "${MV_P}.YAML"
  !insertmacro MV_UNCLAIM "yml"      "${MV_P}.YAML"
  !insertmacro MV_UNCLAIM "toml"     "${MV_P}.TOML"

  DeleteRegValue SHCTX "Software\Classes\.md\OpenWithProgids"       "${MV_P}.Markdown"
  DeleteRegValue SHCTX "Software\Classes\.markdown\OpenWithProgids" "${MV_P}.Markdown"
  DeleteRegValue SHCTX "Software\Classes\.yaml\OpenWithProgids"     "${MV_P}.YAML"
  DeleteRegValue SHCTX "Software\Classes\.yml\OpenWithProgids"      "${MV_P}.YAML"
  DeleteRegValue SHCTX "Software\Classes\.toml\OpenWithProgids"     "${MV_P}.TOML"
  DeleteRegValue SHCTX "Software\Classes\.json\OpenWithProgids"     "${MV_P}.JSON"
  DeleteRegValue SHCTX "Software\Classes\.txt\OpenWithProgids"      "${MV_P}.Text"
  DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids"      "${MV_P}.PDF"
  DeleteRegValue SHCTX "Software\Classes\.html\OpenWithProgids"     "${MV_P}.HTML"
  DeleteRegValue SHCTX "Software\Classes\.htm\OpenWithProgids"      "${MV_P}.HTML"

  ; The four ProgIDs this hook created. The five Tauri created are its own to
  ; remove, and it does.
  DeleteRegKey SHCTX "Software\Classes\${MV_P}.JSON"
  DeleteRegKey SHCTX "Software\Classes\${MV_P}.Text"
  DeleteRegKey SHCTX "Software\Classes\${MV_P}.PDF"
  DeleteRegKey SHCTX "Software\Classes\${MV_P}.HTML"

  System::Call "shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)"
!macroend
