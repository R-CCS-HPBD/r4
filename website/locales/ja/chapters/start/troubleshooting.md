<!-- r4-source-sha256: 97380245b90ba9b48416a57907fc436adc1a5e00865ed9a46fa47b4c073a048b -->

# R4 Platform — トラブルシューティングガイド

> **対象読者:** エンドユーザー、オペレーター、管理者
> **ステータス:** コマンド例とコンテナー／トポロジーに関する注記は 2026-12-03 に更新。サイト固有の名前とポートは、実際のデプロイメントで確認してください

このガイドでは、一般的な問題、その原因、解決方法を説明します。運用上の
エラーコードと診断については、[運用: エラー](../admin/operations/ERRORS.md)と
[運用: 診断](../admin/operations/DIAGNOSTICS.md)を参照してください。

---

## 目次

1. [クライアント側の問題](#client-side-issues)
2. [認証の問題](#authentication-issues)
3. [エンドポイントの問題](#endpoint-issues)
4. [チャット/RAG の問題](#chatrag-issues)
5. [ワークフロー/ジョブの問題](#workflowjob-issues)
6. [デプロイメントの問題](#deployment-issues)
7. [パフォーマンスの問題](#performance-issues)
8. [サポートを受ける](#getting-help)

---

## クライアント側の問題

### "Connection refused" または "Cannot reach gateway"

**症状:** いずれかの `r4` コマンドが接続エラーで失敗します。

**原因:**
- Gateway が動作していない
- 誤った Gateway URL が設定されている
- ネットワーク/VPN に接続していない
- ファイアウォールがポートをブロックしている

**解決方法:**
```bash
# 1. Check the saved profile and authenticated health
r4 config show
r4 health

# 2. Try a different gateway without editing the saved profile
R4_GATEWAY_URL="https://<gateway-host>/<site>" r4 health

# 3. Check if VPN is required and connected
```

### "SSL certificate verify failed"

**症状:** Gateway への接続時に SSL エラーが発生します。

**解決方法:**
```bash
# Only for a deliberate development endpoint with a self-signed cert:
R4_VERIFY_SSL=0 r4 health

# For production: install the private CA into the system/Python trust store.
# Keep certificate verification enabled; do not use R4_VERIFY_SSL=0 as a fix.
```

### "Command not found: r4"

**症状:** `r4: command not found`

**解決方法:**
```bash
# Locate the installed command
command -v r4 || true
export PATH="$HOME/.local/bin:$PATH"

# Re-run the release installer (do not use the unrelated PyPI package named r4)
curl -fsSL https://raw.githubusercontent.com/R-CCS-HPBD/r4/main/scripts/install-r4.sh | bash
r4 --version
```

---

## 認証の問題

### "401 Unauthorized"

**症状:** すべてのリクエストが 401 を返します。

**原因:**
- ログインまたはトークンの有効期限切れ
- 無効な API キー
- 誤った Gateway URL（別の Gateway に対して認証されている）
- Gateway がトークンを拒否している

**解決方法:**
```bash
# 1. See what is wrong; with one login for every site, renew the site tokens
r4 auth status
r4 auth refresh

# 2. Log in again and check the project
r4 auth login --gateway-url <correct-url>
r4 project current

# 3. Inspect saved contexts; choose one explicitly for a command
r4 config context list
R4_PROFILE=<profile-name> r4 auth status

# 4. Clear and re-authenticate
r4 auth logout
r4 auth login --gateway-url <url>
```

### "403 Forbidden"

**症状:** 特定の操作で 403 が発生します。

**原因:**
- 権限不足（プロジェクトメンバーシップ、モデルアクセス）
- レート制限の超過
- 操作に管理者ロールが必要

**解決方法:**
```bash
# Projects adopted on this machine / visible after login
r4 project list

# Authoritative account membership (admin, inside the site's server container)
umrs-server admin user show <username>

# A circle roster is a different audience list, not account membership
r4 circle members <project> <circle>

# Check available models (scope-limited)
r4 model list

# Contact admin for access
```

### ブラウザーでのログインに成功しても r4 が待ち続ける

**症状:** ブラウザーが開き、ログインに成功しますが、CLI が応答を受け取りません。

**原因:** 応答は、ブラウザーが動いているコンピューターの `http://127.0.0.1:18338` に送られます。r4 も同じコンピューターで動かす必要があります。

**解決方法:**
```bash
# On a computer without a browser: a security key, where the login service takes one
r4 auth login --key --gateway-url <url>

# Or a token from your administrator
printf '%s' "$TOKEN" | r4 auth login --api-key-stdin
```

### サイトに自分のアカウントがないと r4 が表示する

**症状:** ブラウザーでログインした後、r4 が "you have no account at this site"、"is disabled"、または "is not linked to your login" と表示します。

**解決方法:** そのサイトの管理者に問い合わせてください。対応が終わったら `r4 auth refresh` を実行します。その間も、他のサイトは使えます。[認証](../user-manual/03-authentication.md#your-sites)を参照してください。

---

## エンドポイントの問題

### エンドポイントが "provisioning" のまま進まない

**症状:** `r4 endpoint up` はジョブ ID を返しますが、エンドポイントが ready 状態になりません。

**原因:**
- Slurm キューがいっぱいで、ジョブがリソースを待っている
- 利用可能な GPU ノードがない
- Slurm パーティションの設定が誤っている

**解決方法:**
```bash
# 1. Check Slurm queue (admin)
squeue -p gpu

# 2. Check specific endpoint status
r4 endpoint status <endpoint-id>

# 3. Check UMRS job status
r4 job describe <job-id>

# 4. Cancel and retry with different model
r4 endpoint down <endpoint-id>
r4 endpoint up --model <smaller-model>

# 5. Check Slurm logs (admin)
sacct -j <slurm-job-id>
```

### エンドポイントが "starting" のまま "ready" にならない

**症状:** エンドポイントが `starting` ステータスのまま、いつまで経っても変わりません。

**原因:**
- モデルの読み込みが遅い（大規模モデルのコールドスタート）
- vLLM の起動に失敗した
- LiteLLM のヘルスチェックが失敗している
- コンテナーランタイムのエラー

**解決方法:**
```bash
# Wait — large models can take 5-15 minutes to load
# Check endpoint details for errors
r4 endpoint status <endpoint-id>

# Admin: check Slurm job output
scontrol show job <slurm-job-id>
# Check container logs on compute node

# Cancel and retry
r4 endpoint down <endpoint-id>
```

### "No endpoints available"

**症状:** チャットまたは推論を実行できません。

**解決方法:**
```bash
# Check active endpoints
r4 endpoint list

# Provision an endpoint
r4 endpoint up --model <model-name>

# If endpoints exist but are "draining":
# Wait for drain to complete or provision new one
r4 endpoint up --model <model-name>
```

---

## チャット/RAG の問題

### チャットが空を返す、またはタイムアウトする

**症状:** チャットリクエストが応答を待ち続けるか、空の応答を返します。

**解決方法:**
```bash
# 1. Check endpoint is ready
r4 endpoint list

# 2. Try with explicit model
r4 chat "test" --model <model-name>

# 3. Increase the request timeout for this invocation
R4_TIMEOUT=120 r4 chat "test" --model <model-name>

# Non-streaming is already the default. Add --stream only to test the streaming path.
```

### RAG が結果を返さない

**症状:** `r4 rag query` が空の結果、または無関係な結果を返します。

**解決方法:**
```bash
# 1. Verify documents were uploaded
r4 rag docs list --project <project>

# 2. Recursively upload a directory when needed
r4 rag bulk-upload ./docs/ --project <project> --recursive

# 3. Try broader query
r4 rag query "broader search terms" --project <project>

# 4. Check project is correct
r4 project current
```

### "Model not found"

**症状:** モデルが見つからないため、チャットまたはエンドポイントのプロビジョニングが失敗します。

**解決方法:**
```bash
# List available models
r4 model list

# Check model name spelling
# Model names are static — use exact name from the list

# If model is missing (admin):
r4 model register <model-name> --path /shared/models/<model-name>
```

---

## ワークフロー/ジョブの問題

### ジョブが即座に失敗する

**症状:** ジョブが投入後まもなく `failed` に遷移します。

**解決方法:**
```bash
# Check job details, attempts and status detail
r4 job describe <job-id>
r4 job describe <job-id> --json

# Common causes:
# - Invalid workflow YAML syntax
# - Missing required parameters
# - Model not available
# - File not found in S3
```

### ジョブが "running" のまま進まない

**症状:** ジョブが予想よりもはるかに長時間 `running` と表示されます。

**解決方法:**
```bash
# Check for long-running steps
r4 job describe <job-id> --json

# Cancel and retry a definition directory or .zip bundle
r4 job cancel <job-id>
r4 workflow run <workflow-dir-or-zip> --params-json '{"input": "data.csv"}'

# Or retry a registered workflow by name; repeat --param for more values
r4 workflow trigger <registered-name> --param input=data.csv

# Admin: check UMRS logs for reconciler issues
```

---

## デプロイメントの問題

### Gateway が起動しない

**症状:** Gateway サービスの起動に失敗します。

**解決方法:**
```bash
# Check environment without printing the JWT secret value
echo $GATEWAY_ENVIRONMENT
test -n "${JWT_SECRET:-}" || echo "JWT_SECRET is unset"

# Per-site front (RCCS example); use the matching -ai4s/-bdrt/-octopus names
podman exec umrs-front-rccs-gateway-nginx nginx -t
podman logs --tail 50 umrs-front-rccs-gateway-sidecar
podman logs --tail 50 umrs-server-rccs

# Stand-alone checkout: inspect its NGINX and UMRS services instead
./r4-local logs gateway-nginx
./r4-local logs umrs
```

`umrs-front` では、ホスト上の Apache が 443 で待ち受け、各サイトをループバック上の
NGINX リスナー（RCCS 50080、AI4S 50082、BDRT 50084、Octopus 50086）へ転送します。
Apache のログは NGINX コンテナーのログとは別です。スタンドアロンの NGINX は 8080 で
待ち受けます。8080 を共通ポートと仮定せず、該当プロファイルで設定されたリスナーを使用してください。

### UMRS が PostgreSQL に接続できない

**症状:** データベース接続エラーにより UMRS の起動に失敗します。

**解決方法:**
```bash
# Verify PostgreSQL is running
pg_isready -h <host> -p 5432

# Check connection from UMRS host
psql -h <host> -U umrs -d umrs -c "SELECT 1"

# Check pgvector extension
psql -h <host> -U umrs -d umrs -c "SELECT * FROM pg_extension WHERE extname='vector'"

# Check firewall rules between UMRS and PostgreSQL
```

### MinIO/S3 に到達できない

**症状:** ファイルのアップロードに失敗し、RAG のインデックス作成に失敗します。

**解決方法:**
```bash
# Check MinIO health
curl http://<s3-host>:9000/status            # SeaweedFS; MinIO profiles: /minio/health/live

# List buckets visible to your account through UMRS (no workstation S3 keys)
r4 bucket list

# Operators: check the deployed store's protected configuration and logs on the host.
# Do not put S3 credentials into shared diagnostics or shell history.
```

---

## パフォーマンスの問題

### チャットのレイテンシーが高い

**原因:**
- モデルが大規模でコールド状態にある（エンドポイントプロビジョニング後の最初のリクエスト）
- HPC ネットワークのレイテンシー
- プロキシーのオーバーヘッド

**緩和方法:**
```bash
# Pre-warm endpoint with a simple request
r4 chat "ping" --model <model>

# Use smaller model for latency-sensitive tasks
r4 endpoint up --model <smaller-model>

# Check endpoint node location vs client location
```

### RAG 検索が遅い

**原因:**
- ドキュメントコレクションが大きい
- ベクトルインデックスが最適化されていない

**緩和方法:**
```bash
# Inspect corpus size before changing query or indexing policy
r4 rag stats --project <project>

# Keep projects separated by corpus; operators can inspect parser/index timings.
```

### エンドポイントのプロビジョニングが遅い

**原因:**
- Slurm キューの競合
- 大規模モデルの読み込み時間
- HPC ノードのコールドブート

**緩和方法:**
```bash
# Use warm pool (system tier, admin-configured)
# Provision during off-peak hours
# Use smaller model for quick iterations
```

---

## サポートを受ける

### 診断コマンド

```bash
# Full config dump
r4 config show

# Version info
r4 --version

# Check all active resources
r4 endpoint list
r4 project list
r4 model list
r4 job list --limit 10

# Gateway + authenticated platform health
r4 health

# Verbose mode for any command
r4 --verbose chat "test"
```

### ログの場所

| コンポーネント | ログパス / コマンド |
|-----------|----------|
| Gateway NGINX | サイトの Gateway コンテナー内: `/var/log/nginx/access.log`、`/var/log/nginx/error.log`、`/var/log/nginx/audit.json.log` |
| Auth sidecar（サイトごとのフロント） | `podman logs umrs-front-rccs-gateway-sidecar`（RCCS の例。`-ai4s`、`-bdrt`、`-octopus` に置き換え） |
| UMRS（サイトごとのフロント） | `podman logs umrs-server-rccs`（RCCS の例。`umrs-server-ai4s`、`umrs-server-bdrt`、`umrs-server-octopus` に置き換え） |
| スタンドアロンのエッジ / UMRS | `./r4-local logs gateway-nginx`。`./r4-local logs umrs` |
| Apache（`umrs-front`） | 個別のホストログ: `/var/log/httpd/umrs-gateway-ssl_access.log` と `/var/log/httpd/umrs-gateway-ssl_error.log` |
| mini-RiVault | `r4 endpoint logs <id> --tail 100`（フォローモードなし。応答にはジョブの試行とログオブジェクトが示されます） |
| Slurm ジョブ | `/var/log/slurm/` または `sacct` |

### エスカレーション

1. このガイドを確認し、次に[運用: エラー](../admin/operations/ERRORS.md)
2. 次に[オペレーターランブック](../admin/operations/OPERATOR_RUNBOOK.md)を確認する（管理者）
3. 診断コマンドを実行し、ログを収集する
4. r4 バージョン、使用したコマンド、完全なエラー出力、ログを添えて GitHub Issue を開く

---

## 関連ドキュメント

| ドキュメント | 目的 |
|----------|---------|
| [ユーザーガイド](user-guide.md) | 使用方法 |
| [管理者ガイド](../admin/admin-guide.md) | デプロイメントと管理 |
| [運用: エラー](../admin/operations/ERRORS.md) | エラーコードリファレンス |
| [運用: 診断](../admin/operations/DIAGNOSTICS.md) | 診断手順 |
| [オペレーターランブック](../admin/operations/OPERATOR_RUNBOOK.md) | 障害の検出と修復 |
| [ユーザーマニュアル: 付録 A](../user-manual/appendix-a-troubleshooting.md) | 追加のトラブルシューティング |
