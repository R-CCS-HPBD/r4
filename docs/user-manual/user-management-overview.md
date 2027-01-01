# User management overview

Use the list for your role. Each step links to the detailed manual page.

R4 does not create or manage UMRS user accounts; administrators use UMRS for those operations. This server-side administration is separate from R4 client access, including the user's existing login step below.

## Administrator

Run these commands on the UMRS host.

1. Add a user: `umrs-server admin user add USERNAME` — [details](20-user-management.md#add-a-user).
2. Give the user a project: `umrs-server admin user add-to-project USERNAME PROJECT_ID` — [details](20-user-management.md#project-membership).
3. Set a Slurm account (quota limits use the site's policy settings): `umrs-server admin user set-slurm-account USERNAME SLURM_ACCOUNT` — [details](20-user-management.md#slurm-account-binding).
4. Let the user log in. Where the sites have a login issuer, link the account: `umrs-server admin user set-oidc-subject USERNAME SUBJECT` — [details](20-user-management.md#one-login-for-every-site). Elsewhere, make a login token: `umrs-server admin token generate-jwt --user USERNAME --project PROJECT_ID --days 90` — [details](20-user-management.md#generate-jwt).
5. Disable a user: `umrs-server admin user disable USERNAME` — [details](20-user-management.md#disable--enable--delete).

## User

1. Log in: `r4 auth login --gateway-url "https://HOST/SITE"` where the gateway names a login service, or with the token from your administrator: `printf '%s' "$JWT" | r4 auth login --api-key-stdin` — [details](03-authentication.md).
2. Register a platform project: `r4 project register PROJECT_ID --name NAME` — [details](13-cli-reference.md#projects-r4-project). This creates the project on the connected platform and makes the signed-in user its owner. `r4 project create` only creates local client configuration; it does not create a UMRS project. Registration is a separate command, not a flag on `create`.
3. See your projects: `r4 project list` — [details](05-projects-models.md#projects). This is an `r4` command; `umrs` does not provide it today.
4. Register your own HPC account: `r4 hpc add SITE` — [details](31-own-hpc-accounts.md). This is an `r4` command; `umrs` does not provide it today.
5. Share a model with a project for reading: `r4 grant create model MODEL_ID --to-project PROJECT_ID` — [details](13-cli-reference.md#grants-r4-grant--model-family-read-grants). This is an `r4` command; `umrs` does not provide it today.
6. Check project quotas: `r4 governance quotas PROJECT_ID [--json]` — [details](13-cli-reference.md#governance). This is an `r4` command; `umrs` does not provide it today.
7. Submit a vision inference task: `r4 vision submit cell.png --model sam3 --adapter sam3` — [details](10-vision.md#submit). This is an `r4` command; `umrs` does not provide it today.
8. Check the vision task status: `r4 vision status <task-id> --model sam3` — [details](10-vision.md#status). This is an `r4` command; `umrs` does not provide it today.
9. Download the vision task results: `r4 vision get <task-id> --model sam3 --output result.pkl` — [details](10-vision.md#get-results). This is an `r4` command; `umrs` does not provide it today.
