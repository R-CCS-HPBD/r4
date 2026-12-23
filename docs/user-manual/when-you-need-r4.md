# When you need R4

Use `umrs` alone to run models, move data, and run workflows. Install R4 when
you want an agent in your terminal, saved agent sessions, or the research
loop. Both commands connect to the same UMRS deployment. You need an account
and a connection profile from your administrator.

## Choose by task

| Task | `umrs` alone | Needs R4 | Where it is documented |
|---|---|---|---|
| Register and serve a model | Yes — `umrs model register` and `umrs endpoint up` | No | [UMRS operations](21-umrs-operations.md#umrs-client) |
| Upload data | Yes — `umrs data upload` or `umrs data dir-upload` | No | [UMRS file operations](21-umrs-operations.md#file-operations) |
| Run a workflow and get results | Yes — `umrs workflow run` and `umrs workflow results` | No | [UMRS client commands](../../umrs/demos/31_client_management/README.md#command-quick-reference) |
| Search a bucket | Yes — `umrs knn` finds similar indexed images | No | [UMRS user guide](../../umrs/doc/user_guide.md#quick-reference) |
| Use agents in a terminal | No | Yes — `r4 console` or `r4 companion` | [Chat and Companion](04-chat.md#interactive-console-v3) |
| Run the durable research-loop engine | No | Yes — `r4 project loop start` | [Autonomous research](26-autonomous-research.md) |
| Use remote agent sessions | No | Yes — `r4 session start` | [Remote sessions](30-frontend-venue.md#starting-a-remote-session) |
| Search the knowledge catalogue | No | Yes — `r4 knowledge query` or `r4 data catalog search` | [Knowledge management](27-knowledge-management.md#271-unified-knowledge-query) |
| Create and register your own project | No — **today only in `r4`** | Yes — `r4 project create` and `r4 project register` | [Projects and models](05-projects-models.md#projects) |
| Use your own HPC accounts | No — **today only in `r4`** | Yes — `r4 hpc add` | [Your own HPC accounts](31-own-hpc-accounts.md) |
| Read governance quotas | No — **today only in `r4`** | Yes — `r4 governance quotas` | [CLI reference](13-cli-reference.md#governance) |
| Share assets with users or projects | No — **today only in `r4`** | Yes — `r4 grant` and the `access` commands | [CLI reference](13-cli-reference.md#grants-r4-grant--model-family-read-grants) |
| Submit and fetch a vision task directly | No — **today only in `r4`** | Yes — `r4 vision submit`, `r4 vision status`, and `r4 vision get` | [Vision](10-vision.md) |

Remote agent sessions also require the optional R4 session add-on (package
`umrs-r4`) on the server. Base UMRS runs models, workflows and jobs without
it. See [Starting a remote session](30-frontend-venue.md#starting-a-remote-session).

The last five rows are part of step C3 in
[ADR-128](../adr/128-umrs-client-and-r4-separation.md). The plan moves them
to `umrs`, but that work is not complete. This table describes the commands
available today.

## Install only what you need

### UMRS alone

From a UMRS source checkout, install the full client as shown in the
[UMRS user guide](../../umrs/doc/user_guide.md#1-install-the-client):

```bash
cd umrs/src
python3 -m venv ~/.venv/umrs
source ~/.venv/umrs/bin/activate   # or: . ~/.venv/umrs/bin/activate
pip install '.[client-full]'       # direct ZMQ, data transfer, and S3 operations
```

Both client installation options provide the `umrs` CLI and the
[shared Python client](../../umrs/doc/python_client.md). The shared client
supports programmatic model, data, and workflow operations without installing
R4. R4 is the optional agent layer.

For gateway-only HTTP use, install `'.[client]'` instead. Then follow the
[UMRS login guide](../../umrs/doc/onboarding.md#creating-a-profile-recommended).

### Full R4

Use the installer from the [quick start](02-quickstart.md#step-1-install-the-client):

```bash
curl -fsSL https://raw.githubusercontent.com/R-CCS-HPBD/r4/main/scripts/install-r4.sh | bash
export PATH="$HOME/.local/bin:$PATH"   # only if the installer says so
```

The installer installs both `r4` and `umrs`. Do not use `pip install r4`:
that name belongs to an unrelated package on PyPI. After installation, run
`r4 login --api-key TOKEN` with the token from your administrator.
