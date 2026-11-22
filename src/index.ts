#!/usr/bin/env node
import { Command } from 'commander';
import {
  authList,
  authLogin,
  authLogout,
  authStatus,
  authUse,
  die,
  disconnect,
  doctor,
  env,
  forget,
  install,
  list,
  reconnect,
  restore,
  selfUpdate,
  uninstall,
  update,
} from './commands.js';
import { setLang, t } from './i18n.js';
import { dim, flags, setColor } from './ui.js';
import { refreshRegistry } from './registry.js';
import { pkg, updateNotice } from './version.js';

// --lang has to win before the command tree is built, because every
// description below is translated at construction time.
{
  const i = process.argv.findIndex((a) => a === '--lang' || a.startsWith('--lang='));
  const value = i < 0 ? undefined : process.argv[i].includes('=') ? process.argv[i].split('=')[1] : process.argv[i + 1];
  if (value) {
    try {
      setLang(value);
    } catch (e) {
      die((e as Error).message);
    }
  }
}

/** Two-column example block; the right column is translated. */
const examples = (rows: [string, string][]) => {
  const w = Math.max(...rows.map(([cmd]) => cmd.length));
  return `\n${t('Examples:')}\n${rows.map(([cmd, what]) => `  ${cmd.padEnd(w)}   ${t(what)}`).join('\n')}`;
};

/** commander's own labels are hardcoded English; patch its output on the way out. */
const localise = (s: string) =>
  s
    .replace(/^Usage:/m, t('Usage:'))
    .replace(/^Arguments:/m, t('Arguments:'))
    .replace(/^Options:/m, t('Options:'))
    .replace(/^Commands:/m, t('Commands:'))
    .replace(/\(default: (.+?)\)/g, (_, v) => t`(default: ${v})`)
    .replace(/^error: unknown command '(.+?)'/m, (_, v) => t`error: unknown command '${v}'`)
    .replace(/^error: unknown option '(.+?)'/m, (_, v) => t`error: unknown option '${v}'`)
    .replace(/^error: missing required argument '(.+?)'/m, (_, v) => t`error: missing required argument '${v}'`)
    .replace(/^error: option '(.+?)' argument missing/m, (_, v) => t`error: option '${v}' argument missing`)
    .replace(/\(Did you mean (.+?)\?\)/, (_, v) => t`(Did you mean ${v}?)`);

const program = new Command();
program
  .name('rstcli')
  .description(t('RST AI tooling quick installer'))
  .version(pkg.version, '-V, --version', t('output the version number'))
  .helpOption('-h, --help', t('display help for command'))
  .helpCommand('help [command]', t('display help for command'))
  .configureOutput({
    writeOut: (s) => process.stdout.write(localise(s)),
    writeErr: (s) => process.stderr.write(localise(s)),
  })
  .option('--no-color', t('plain output (also honours NO_COLOR / FORCE_COLOR)'))
  .option('--lang <lang>', t('output language: en or zh (default: follows the system locale)'))
  .hook('preAction', async (_, actionCommand) => {
    const o = actionCommand.optsWithGlobals();
    if (o.color === false) setColor(false);
    if (o.verbose) flags.verbose = true;
    // Tool registry: cached daily from npm; builtin list if that fails. Not for
    // commands that never look at tools, and not when the user asked for offline.
    const noTools = ['auth', 'env', 'self-update', 'help'].includes(actionCommand.parent?.name() === 'auth' ? 'auth' : actionCommand.name());
    if (!noTools && !o.offline) await refreshRegistry();
  })
  // Passive "a newer rstcli exists" line, once a day, only on a terminal and
  // never inside --json output. doctor already reports it in full.
  .hook('postAction', async (_, actionCommand) => {
    if (!process.stdout.isTTY || flags.json || ['doctor', 'self-update'].includes(actionCommand.name())) return;
    const notice = await updateNotice();
    if (notice) console.log(dim(`\n${notice}`));
  })
  .addHelpText(
    'after',
    () =>
      `${examples([
        ['rstcli auth login', 'save RST credentials'],
        ['rstcli install', 'pick tools, connect them to RST'],
        ['rstcli list', 'what is installed and connected'],
        ['rstcli doctor', 'check the environment'],
      ])}\n\n${t`Docs: ${`https://www.npmjs.com/package/${pkg.name}`}`}`,
  );

program
  .command('install [tools...]')
  .alias('i')
  .description(t('install AI coding tools and connect them to RST (accepts tool@version for npm tools)'))
  .option('--all', t('select every known tool'))
  .option('--capabilities <list>', t('comma separated RST capabilities to connect'))
  .option('--scope <scope>', t('write MCP config for the whole machine or this project only'), 'global')
  .option('--force', t('reinstall even when already on PATH'))
  .option('--dry-run', t('print what would run, change nothing'))
  .option('--no-connect', t('install only, write no RST config'))
  .option('-v, --verbose', t('show full installer output'))
  .option('-y, --yes', t('skip prompts and confirmation'))
  .option('--json', t('machine readable output (needs -y or --dry-run)'))
  .addHelpText('after', () =>
    examples([
      ['rstcli install', 'pick tools and capabilities interactively'],
      ['rstcli install claude-code gemini -y', 'install two tools, connect with cached capabilities'],
      ['rstcli install gemini@0.50.1 --scope project -y', 'pin a version, write config into this folder'],
      ['rstcli install --all --dry-run', 'preview every command without running any'],
      ['rstcli i --all -y --json', 'CI: everything, no prompts, JSON result'],
    ]),
  )
  .action(install);

program
  .command('update [tools...]')
  .alias('up')
  .description(t('upgrade installed tools that are behind the registry'))
  .option('--all', t('update everything already installed'))
  .option('--dry-run', t('print what would run, change nothing'))
  .option('-v, --verbose', t('show full installer output'))
  .option('-y, --yes', t('skip prompts'))
  .option('--json', t('machine readable output (needs -y or --dry-run)'))
  .addHelpText('after', () =>
    examples([
      ['rstcli update --all --dry-run', 'see which tools are behind the registry'],
      ['rstcli update gemini qwen', 'upgrade two tools'],
    ]),
  )
  .action(update);

program
  .command('uninstall <tools...>')
  .alias('rm')
  .description(t('remove tools installed through this CLI'))
  .option('--purge-config', t('also drop the "rst" server from their MCP config'))
  .option('--dry-run', t('print what would run, change nothing'))
  .option('-v, --verbose', t('show full uninstaller output'))
  .option('-y, --yes', t('skip confirmation'))
  .option('--json', t('machine readable output (needs -y or --dry-run)'))
  .addHelpText('after', () =>
    examples([
      ['rstcli uninstall gemini --purge-config -y', 'remove the tool and its "rst" MCP entry'],
      ['rstcli rm cline --dry-run', 'preview only'],
    ]),
  )
  .action(uninstall);

program
  .command('disconnect [tools...]')
  .description(t('drop the "rst" server from MCP configs; the tools stay installed'))
  .option('--all', t('every tool that is connected'))
  .option('--scope <scope>', t('global, project, or all'), 'all')
  .option('--dry-run', t('print what would run, change nothing'))
  .option('-y, --yes', t('skip confirmation'))
  .option('--json', t('machine readable output (needs -y or --dry-run)'))
  .addHelpText('after', () =>
    examples([
      ['rstcli disconnect gemini -y', 'remove the rst entry from both scopes, keep the tool'],
      ['rstcli disconnect --all --scope project', 'clean this folder only'],
    ]),
  )
  .action(disconnect);

program
  .command('reconnect [tools...]')
  .description(t('rewrite connected configs for the active profile (after `auth use`)'))
  .option('--all', t('every tool that is connected'))
  .option('--scope <scope>', t('global, project, or all'), 'all')
  .option('--capabilities <list>', t('comma separated capabilities (default: last chosen)'))
  .option('--dry-run', t('print what would run, change nothing'))
  .option('-y, --yes', t('skip confirmation'))
  .option('--json', t('machine readable output (needs -y or --dry-run)'))
  .addHelpText('after', () =>
    examples([
      ['rstcli auth use staging && rstcli reconnect --all -y', 'after switching profiles, point every connected tool at it'],
      ['rstcli reconnect gemini --dry-run', 'see what a reconnect would rewrite'],
    ]),
  )
  .action(reconnect);

program
  .command('restore <tool>')
  .description(t('put a config back from one of its .bak-* copies'))
  .option('--scope <scope>', t('which config: global or project'), 'global')
  .option('--list', t('show the backups and exit'))
  .option('--latest', t('take the newest backup without asking'))
  .option('-y, --yes', t('skip confirmation'))
  .option('--json', t('machine readable output'))
  .addHelpText('after', () =>
    examples([
      ['rstcli restore gemini', 'pick a backup interactively'],
      ['rstcli restore gemini --latest -y', 'roll back to the newest backup, no questions'],
    ]),
  )
  .action(restore);

program
  .command('env')
  .description(t('print shell exports for the active profile: eval "$(rstcli env)"'))
  .option('--shell <shell>', t('sh (default on unix), pwsh (default on Windows), fish, cmd'))
  .option('--show', t('print even on a terminal (the key becomes visible)'))
  .addHelpText('after', () =>
    examples([
      ['eval "$(rstcli env)"', 'load the key into this shell'],
      ['rstcli env --shell pwsh | Invoke-Expression', 'same for PowerShell'],
    ]),
  )
  .action(env);

program
  .command('forget [tools...]')
  .description(t('drop tools from the install cache without uninstalling them'))
  .option('--all', t('clear the whole cache'))
  .addHelpText('after', () =>
    examples([
      ['rstcli forget cursor', 'the app was removed by hand; stop listing it'],
      ['rstcli forget --all', 'start the cache over'],
    ]),
  )
  .action(forget);

program
  .command('list')
  .alias('ls')
  .description(t('installed / connected status of every known tool'))
  .option('--json', t('machine readable output'))
  .action(list);

program
  .command('doctor')
  .description(t('check environment and installed tools'))
  .option('--offline', t('skip the update check'))
  .option('--json', t('machine readable output'))
  .addHelpText('after', () =>
    examples([
      ['rstcli doctor', 'full check, including whether a newer rstcli exists'],
      ['rstcli doctor --offline', 'same, without touching the network'],
      ['rstcli doctor --json', 'for scripts; exit code 1 when something is wrong'],
    ]),
  )
  .action(doctor);

program
  .command('self-update')
  .description(t('upgrade rstcli itself to the latest release on npm'))
  .option('--dry-run', t('only say whether a newer release exists'))
  .action(selfUpdate);

const auth = program.command('auth').description(t('RST credentials, used when connecting tools'));
auth
  .command('login')
  .description(t('save RST API credentials'))
  .option('--api-base-url <url>')
  .option('--api-key <key>', t('lands in shell history and `ps` — prefer --api-key-stdin or $RST_API_KEY'))
  .option('--api-key-stdin', t('read the key from stdin: rstcli auth login --api-key-stdin < key.txt'))
  .option('--project <project>')
  .option('--name <profile>', t('store under a named profile (default: the active one)'))
  .option('--no-verify', t('skip the credential check against the API'))
  .addHelpText('after', () =>
    examples([
      ['rstcli auth login', 'interactive'],
      ['printf \'%s\' "$KEY" | rstcli auth login --api-key-stdin --api-base-url https://api.rst.example.com --project prod', ''],
      ['RST_API_KEY=... rstcli auth login --api-base-url https://api.rst.example.com --project prod --name prod', ''],
    ]),
  )
  .action(authLogin);
auth
  .command('status')
  .description(t('show the active credentials'))
  .option('--check', t('also ask the API whether the key is still accepted'))
  .option('--json', t('machine readable output (key masked)'))
  .action(authStatus);
auth.command('list').description(t('list stored profiles')).action(authList);
auth.command('use [name]').description(t('switch the active profile')).action(authUse);
auth
  .command('logout')
  .description(t('remove stored credentials'))
  .option('--name <profile>', t('remove one profile instead of the active one'))
  .option('--all', t('remove every profile'))
  .option('-y, --yes', t('skip confirmation'))
  .action(authLogout);

try {
  await program.parseAsync(process.argv);
} catch (err) {
  // inquirer throws ExitPromptError on Ctrl+C
  if ((err as { name?: string })?.name === 'ExitPromptError') {
    console.log(`\n${t('aborted')}`);
    process.exit(130);
  }
  die(err instanceof Error ? err.message : String(err));
}
