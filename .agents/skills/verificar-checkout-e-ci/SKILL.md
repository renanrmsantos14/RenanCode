---
name: verificar-checkout-e-ci
description: "Verifica o sparse checkout das worktrees novas (t3.json worktreeSparsePatternsPath, sem .repos/) e a divisão dos jobs de teste do CI (ci-changes, test_mobile e o gate Check). Use após mudar t3.json, scripts/worktree-sparse-checkout, scripts/sync-reference-repos.ts, .github/scripts/ci-changes.cjs, .github/actions/ci-changes/** ou os jobs de teste do .github/workflows/ci.yml."
---

# Verificar checkout das worktrees e jobs de teste do CI

## Cobre

- `t3.json` → `scripts/worktree-sparse-checkout`: worktrees novas ficam sem `.repos/`. É lido da branch base, então só vale depois do merge.
- `scripts/sync-reference-repos.ts`: o `git add --sparse` continua funcionando numa worktree sem `.repos/`.
- `.github/scripts/ci-changes.cjs`, `.github/actions/ci-changes/action.yml`, `.github/workflows/ci.yml`: `@t3tools/mobile` fica fora do job Test e roda em `Test Mobile 1/2`, que entram no `needs` do Check.

## Roteiro

1. Padrões numa worktree temporária ao lado desta (não em `/tmp`):
   `git worktree add --no-checkout --detach ../sparse-tmp HEAD && git -C ../sparse-tmp sparse-checkout set --no-cone --stdin < scripts/worktree-sparse-checkout && git -C ../sparse-tmp reset -q --hard HEAD`
   Esperado: `git -C ../sparse-tmp ls-files -t | grep -c '^H'` bem abaixo de `git ls-files | wc -l`, `apps/` presente e `.repos/` ausente. Remova com `git worktree remove --force ../sparse-tmp`.
2. Detector, na raiz:
   `node -e "const {decide,readWorkspace}=require('./.github/scripts/ci-changes.cjs');const p=readWorkspace();for (const f of [['apps/mobile/src/a.tsx'],['apps/server/src/a.ts'],null]){const o=decide(f,p,false).outputs;console.log(f&&f[0],o.test_mobile,o.test_packages.includes('@t3tools/mobile'))}"`
   Esperado: mobile `true false`, servidor `false false`, tudo (`null`) `true false`.
3. YAML: `python3 -c "import yaml;d=yaml.safe_load(open('.github/workflows/ci.yml'));print('test_mobile' in d['jobs']['check']['needs'])"` → `True`.
4. No PR: `Test Mobile 1` e `Test Mobile 2` verdes, mobile ausente do log do job Test e Check verde (`ci_logs`).
5. Depois do merge, crie uma thread em worktree: o passo "Check out files" fica mais curto e `.repos/` não aparece.

## Casos de borda

- PR só de servidor: os jobs `Test Mobile` aparecem como pulados e o Check continua verde.
- `vpr sync:repos` numa worktree sparse: o `git add` não pode falhar com "outside of your sparse-checkout definition", e arquivo apagado no upstream tem de sair do índice (o `git rm --cached --sparse` antes do `add` cuida disso; sem ele, `add --all` ignora o que está fora do disco).
