/**
 * Claude Code wrapper of ATLAS terminals on Windows (PLAN-091), for PowerShell and cmd. It
 * reports the session and its turns for the terminal tab and nothing else: shared context,
 * the status line and Codex stay POSIX only. Git Bash does not run `.cmd` files by name, so
 * there `claude` is still the user's own.
 *
 * Batch files are read in the console's code page: no path is ever written in them. They
 * find their folder with `%~dp0` and everything else in environment variables.
 */
export const WINDOWS_CLAUDE_WRAPPER = 'claude.cmd';
export const WINDOWS_TURN_HOOK = 'atlas-hook.cmd';
export const WINDOWS_CLAUDE_SETTINGS = 'claude-settings.json';

const lines = (script: string) => script.replace(/\r?\n/g, '\r\n');

/**
 * Looks for the real CLI (`claude.exe`, or the `claude.cmd` npm installs) and runs it with
 * the user's arguments and exit code. `ATLAS_RUN_SEED` is random per terminal: `%RANDOM%`
 * alone repeats between scripts started in the same second. The run keeps the shape of the
 * POSIX one, but its first eight digits are the seed, not a date.
 */
export function windowsClaudeWrapper(subcommands: readonly string[]): string {
  return lines(`@echo off
rem ATLAS wrapper for claude (PLAN-091): tells the ATLAS terminal tab what Claude Code does.
setlocal EnableExtensions DisableDelayedExpansion
set "atlas_real="
for %%I in (claude.exe) do set "atlas_real=%%~$PATH:I"
if defined atlas_real goto atlas_found
set "atlas_self=%~dp0"
set "atlas_self=%atlas_self:~0,-1%"
call set "atlas_path=%%PATH:%atlas_self%;=%%"
for %%I in (claude.cmd) do set "atlas_real=%%~$atlas_path:I"
if /i "%atlas_real%"=="%~f0" set "atlas_real="
if defined atlas_real goto atlas_found
echo claude: command not found 1>&2
exit /b 127

:atlas_found
set "atlas_track="
set "atlas_settings="
if not defined ATLAS_TERMINAL_ID goto atlas_run
if not defined ATLAS_RUN_SEED goto atlas_run
if not defined ATLAS_EVENTS_DIR goto atlas_run
if not exist "%ATLAS_EVENTS_DIR%\\" goto atlas_run
for %%A in (${subcommands.join(' ')} --version -v --help -h) do if "%~1"=="%%A" goto atlas_run
set "atlas_track=1"
if exist "%~dp0${WINDOWS_CLAUDE_SETTINGS}" set "atlas_settings=%~dp0${WINDOWS_CLAUDE_SETTINGS}"
rem A session started with its own --settings keeps them unchanged.
:atlas_arguments
if "%~1"=="" goto atlas_start
if "%~1"=="--settings" set "atlas_settings="
shift /1
goto atlas_arguments

:atlas_start
set "atlas_time=%TIME: =0%"
set "ATLAS_RUN=%ATLAS_RUN_SEED%T%atlas_time:~0,2%%atlas_time:~3,2%%atlas_time:~6,2%-%RANDOM%"
call :atlas_event start null

:atlas_run
if /i "%atlas_real:~-4%"==".cmd" goto atlas_run_script
if defined atlas_settings goto atlas_run_settings
"%atlas_real%" %*
goto atlas_end
:atlas_run_settings
"%atlas_real%" --settings "%atlas_settings%" %*
goto atlas_end
:atlas_run_script
if defined atlas_settings goto atlas_run_script_settings
call "%atlas_real%" %*
goto atlas_end
:atlas_run_script_settings
call "%atlas_real%" --settings "%atlas_settings%" %*

:atlas_end
set "atlas_code=%ERRORLEVEL%"
if defined atlas_track call :atlas_event end %atlas_code%
exit /b %atlas_code%

rem Written aside and then renamed, so ATLAS never reads half a file. Never fails claude.
:atlas_event
set "atlas_tmp=%ATLAS_EVENTS_DIR%\\.%ATLAS_RUN%.%~1.tmp"
2>nul >"%atlas_tmp%" echo {"event":"%~1","provider":"claude","run":"%ATLAS_RUN%","terminalId":"%ATLAS_TERMINAL_ID%","projectId":"","exitCode":%~2,"head":""}
move /y "%atlas_tmp%" "%ATLAS_EVENTS_DIR%\\%ATLAS_RUN%.%~1.json" >nul 2>&1
exit /b 0
`);
}

/** Reports a turn phase, like the POSIX `atlas-hook`: prints nothing and always exits 0. */
export const WINDOWS_TURN_HOOK_CONTENT = lines(`@echo off
rem ATLAS turn hook (PLAN-091): tells the ATLAS terminal tab where Claude Code is.
setlocal EnableExtensions DisableDelayedExpansion
if not defined ATLAS_RUN exit /b 0
if not defined ATLAS_TERMINAL_ID exit /b 0
if not defined ATLAS_EVENTS_DIR exit /b 0
if not exist "%ATLAS_EVENTS_DIR%\\" exit /b 0
for %%P in (working responded waiting idle) do if "%~1"=="%%P" goto atlas_phase
exit /b 0
:atlas_phase
set "atlas_tmp=%ATLAS_EVENTS_DIR%\\.%ATLAS_RUN%.turn.%RANDOM%%RANDOM%.tmp"
2>nul >"%atlas_tmp%" echo {"event":"turn","provider":"claude","run":"%ATLAS_RUN%","terminalId":"%ATLAS_TERMINAL_ID%","projectId":"","phase":"%~1"}
move /y "%atlas_tmp%" "%ATLAS_EVENTS_DIR%\\%ATLAS_RUN%.turn.json" >nul 2>&1
if exist "%atlas_tmp%" del /q "%atlas_tmp%" >nul 2>&1
exit /b 0
`);

/**
 * Hook command in Claude Code's exec form (`args`): cmd.exe starts directly, about ten times
 * faster than PowerShell. It runs after every tool, so its cost matters.
 */
export const windowsTurnHook = (hookFile: string, phase: string) => ({
  type: 'command',
  command: 'cmd.exe',
  args: ['/d', '/c', 'call', hookFile, phase],
});

/**
 * Starts the real Claude Code from PowerShell, past the wrapper: a batch file cuts an argument
 * at its first line break, and prompts ATLAS prepares have many lines. Those runs report no
 * turns, as before the wrapper existed.
 */
export const REAL_CLAUDE_IN_POWERSHELL =
  '& (Get-Command claude.exe, claude.ps1, claude -CommandType Application, ExternalScript ' +
  '-ErrorAction SilentlyContinue | Select-Object -First 1)';
