; Inno Setup script — builds Gutenberg-Downloader-Setup.exe
; Compile:  ISCC.exe installer.iss   (Inno Setup 6)

#define AppName "Gutenberg Downloader"
#define AppVer  "1.1"
#define AppExe  "Gutenberg-Downloader.exe"

[Setup]
AppId={{B6A4F1C2-9E3D-4A77-9C21-7E0B2A6D3F10}
AppName={#AppName}
AppVersion={#AppVer}
AppPublisher=liyanghusky
AppPublisherURL=https://github.com/liyanghusky/gutenberg-downloader
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\{#AppExe}
OutputDir=installer_out
OutputBaseFilename=Gutenberg-Downloader-Setup
SetupIconFile=app.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "zh"; MessagesFile: "ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "dist\{#AppExe}"; DestDir: "{app}"; Flags: ignoreversion
Source: "README.md";       DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\{#AppName}";          Filename: "{app}\{#AppExe}"
Name: "{group}\Uninstall {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}";    Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent
