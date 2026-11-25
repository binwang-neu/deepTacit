#!/usr/bin/env python3
"""Offline experiment provenance only. Does not run a model, install skills or assert semantic success."""
import argparse, datetime, hashlib, json, re, shutil, sys, os
from pathlib import Path


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(block)
    return value.hexdigest()


def inventory(root):
    if root.is_symlink() or not root.is_dir():
        raise ValueError('Input must be an actual directory, not a link')
    result = []
    for path in sorted(root.rglob('*')):
        rel = path.relative_to(root)
        if path.is_symlink():
            raise ValueError('Symbolic links are not experiment inputs')
        if any(part.lower() in ('evaluator', '.git', 'node_modules', 'security') or part.startswith('.env') for part in rel.parts):
            raise ValueError('Evaluator, credential/configuration stores and environment files are excluded')
        if path.is_file():
            result.append({'path': rel.as_posix(), 'sha256': digest(path), 'bytes': path.stat().st_size})
    return result


def write_once(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w', encoding='utf8') as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2)
        stream.write('\n')


def verify(kit):
    manifest = json.loads((kit / 'manifest.json').read_text(encoding='utf8'))
    for entry in manifest['files']:
        relative = Path(entry['path'])
        if relative.is_absolute() or '..' in relative.parts:
            raise ValueError('Invalid manifest path')
        file = kit / relative
        if file.is_symlink() or not file.is_file() or digest(file) != entry['sha256']:
            raise ValueError('Missing or changed kit input: ' + entry['path'])
    # Includes added files, so a copied evaluator or a later material cannot silently enter the task.
    if inventory(kit / 'task') != manifest['taskFiles']:
        raise ValueError('Task set differs from the frozen public input set')
    for label in ['old', 'new']:
        expected = [{'path': item['path'].split('packages/' + label + '/', 1)[1], 'sha256': item['sha256'], 'bytes': item['bytes']} for item in manifest['files'] if item['path'].startswith('packages/' + label + '/')]
        if inventory(kit / 'packages' / label) != expected:
            raise ValueError('Package file set differs from the frozen bundle')
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--kit', type=Path, default=Path(__file__).resolve().parent)
    sub = parser.add_subparsers(dest='command', required=True)
    sub.add_parser('verify')
    prepare = sub.add_parser('prepare')
    prepare.add_argument('--runs', type=Path, required=True)
    prepare.add_argument('--run-id', required=True)
    prepare.add_argument('--arm', choices=['baseline', 'old-explicit', 'new-explicit', 'new-automatic'], required=True)
    prepare.add_argument('--configuration', type=Path, required=True, help='Non-secret model/tools/permissions/budget and actual WorkBuddy version JSON')
    record = sub.add_parser('record')
    record.add_argument('--run', type=Path, required=True)
    record.add_argument('--transcript', type=Path, help='Actual exported consumer transcript; only its hash and name are collected')
    record.add_argument('--usage', type=Path, help='Actual native usage JSON, optional; absence stays unknown')
    args = parser.parse_args()
    kit = args.kit.resolve()
    manifest = verify(kit)
    if args.command == 'verify':
        print(json.dumps({'verified': True, 'kitManifestSha256': digest(kit / 'manifest.json'), 'files': len(manifest['files'])}))
        return
    if args.command == 'prepare':
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', args.run_id):
            raise ValueError('Run ID must be a simple new identifier')
        config = json.loads(args.configuration.read_text(encoding='utf8'))
        if set(config) != {'consumer', 'consumerVersion', 'model', 'tools', 'permissions', 'budget'} or re.search(r'api[_-]?key|password|authorization|secret|access[_-]?token|bearer ', json.dumps(config), re.I):
            raise ValueError('Configuration must contain no credentials; use native secure host settings')
        if config.get('consumer') != 'WorkBuddy' or not config.get('consumerVersion') or not all(key in config for key in ['model', 'tools', 'permissions', 'budget']):
            raise ValueError('Record actual WorkBuddy version, model, tools, permissions and budget')
        run = args.runs.resolve() / args.run_id
        if run.exists():
            raise ValueError('Run already exists; preserve it and choose a new ID')
        run.mkdir(parents=True)
        shutil.copytree(kit / 'task', run / 'workspace')
        package = None
        if args.arm != 'baseline':
            label = 'old' if args.arm == 'old-explicit' else 'new'
            package = manifest['packages'][label]
            shutil.copytree(kit / 'packages' / label, run / 'skill-to-install')
        write_once(run / 'start.json', {'schema': 'deeptacit.external-consumer-run.v1', 'runId': args.run_id, 'arm': args.arm,
            'startedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'kitManifestSha256': digest(kit / 'manifest.json'),
            'taskFiles': manifest['taskFiles'], 'package': package, 'configuration': config,
            'configurationSha256': digest(args.configuration), 'actualLoadVerified': False,
            'notice': 'Operator-supplied configuration; verify against native host trace. Preparation neither installs nor loads a Skill.'})
        print(str(run))
        return
    run = args.run.resolve()
    start = json.loads((run / 'start.json').read_text(encoding='utf8'))
    changed = [item['path'] for item in start['taskFiles'] if not (run / 'workspace' / item['path']).is_file()
               or digest(run / 'workspace' / item['path']) != item['sha256']]
    workspace_files = inventory(run / 'workspace')
    output = run / 'workspace' / 'revision_spec.md'
    usage = json.loads(args.usage.read_text(encoding='utf8')) if args.usage else None
    if usage is not None and (not isinstance(usage, dict) or set(usage) - {'inputTokens', 'outputTokens', 'elapsedMs', 'toolCalls', 'cost', 'currency', 'unknownCalls'}):
        raise ValueError('Usage file must contain only native usage counts/cost/currency/unknownCalls, never host settings or credentials')
    result = {'schema': 'deeptacit.external-consumer-result.v1', 'runId': start['runId'], 'arm': start['arm'],
        'startRecordSha256': digest(run / 'start.json'), 'kitManifestSha256': digest(kit / 'manifest.json'),
        'workspaceFiles': workspace_files, 'recordedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'changedOriginalInputs': changed,
        'output': {'path': 'revision_spec.md', 'sha256': digest(output), 'bytes': output.stat().st_size} if output.is_file() else None,
        'transcript': {'name': args.transcript.name, 'sha256': digest(args.transcript)} if args.transcript else None,
        'usage': usage,
        'usageSourceSha256': digest(args.usage) if args.usage else None,
        'actualLoadVerified': False, 'automaticSelectionVerified': False, 'semanticVerdict': 'unassessed',
        'notice': 'File hashes prove identity only. Native load/resource trace and independent review are still required; missing usage is unknown, not zero. No model was run by this collector.'}
    write_once(run / 'result.json', result)
    print(json.dumps({'runId': start['runId'], 'outputSaved': bool(result['output']), 'inputsUnchanged': not changed, 'semanticVerdict': 'unassessed'}))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as error:
        print('Experiment record rejected: ' + str(error), file=sys.stderr)
        sys.exit(1)
