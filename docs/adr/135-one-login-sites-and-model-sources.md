# ADR-135: One UMRS login; HPC sites come from UMRS; model sources are a separate choice

**Status:** Accepted (2026-12-22, maintainer: "the umrs site is connected to one or multiple hpc sites, so it might be able to get simpler some how", then "seems nice. go with it"). The direction is the maintainer's; details marked *(agent decision)* were chosen by the agent and can be overruled by name. Nothing is built yet.
**Date:** 2026-12-22
**Amended by:** ADR-137 (2026-12-23: D-2 and D-3, see the note under Decision)
**Amends:** [ADR-062](062-model-locality-data-class.md) (a project may allow named public providers, D-6), [ADR-112](112-user-hpc-accounts-gated-delegation.md) (when the registration is asked for, D-4)
**Relates to:** [ADR-060](060-topology-one-umrs-hub.md) (one hub per institution; unchanged), gap rows D-06, D-37, D-47, D-51, D-68
**Plan:** one-login-sites-models-plan-2026-12-22.md

## Context

Verified on 2026-12-22 at parent `bfae99365`, UMRS `dc31950b`.

- **A person logs in once per cluster.** Each front has its own gateway path and server, and `r4 login` stores one platform source for each. An institution's four clusters look like four platforms.
- **`r4 source` means two things.** A source is a platform (projects, jobs, files) or a model provider. Until #3458 one `active` name stood for both, so a login replaced the chosen model source.
- **The servers already share almost everything.** Jobs, projects, knowledge, buckets, catalogs and the endpoint registry are in one database, with one object store (hub plan). User rows are keyed by (venue, username).
- **A login already works beyond one site at the token level**; what a person may do there has to be decided per site. The plan holds the survey.
- **A `sensitive` project has no way to allow one provider.** The choices are the site-wide institutional list, which opens a host to every sensitive project on the site, or `non_sensitive`, which opens the project to every provider.

## Decision

- **D-1. Four words for the user.** *UMRS* is where you log in. An *HPC site* is where work runs. A *model source* is where a model answers. A *project* says what is allowed. Changing one never changes another.
- **D-2. One login per UMRS.** One token is good at every site of the institution. It proves who the person is. What they may do at a site comes from their user row there, **never from the token alone**: a role applies only where the row of that venue has it, and an absent or disabled row is refused. This rule ships before D-3 is switched on.
  - *(agent decision, 2026-12-22)* The first form of the rule covers the `admin` role: the credential must say admin **and** the venue's own enabled row must be an admin. The row alone adds nothing. Settings `UMRS_VENUE_ADMIN` and `GATEWAY_VENUE_ADMIN`: `off` (default), `report`, `enforce`. A role that cannot be read makes an ordinary user at the gateway, and a 503 where the server gets a signed admin identity. Refusing every caller without a row is ADR-097's `enforce`, a separate switch.
  - *(amended 2026-12-23, ADR-137)* One **login** is good at every site, not one token. r4 exchanges the login for a short token of each site it uses. The user still logs in once, and rights still come from the site's row.
- **D-3. UMRS lists its sites.** `GET /umrs/sites` answers for the verified caller: name, label, gateway path, health, how work runs there (service account or own account), and the state of the caller's account. The roster is operator configuration, the `venues:` map of H-3b, with keys equal to the venue names; no site name is in code. r4 stores one platform with its sites. An older server without the route keeps today's behaviour.
  - *(agent decision)* A site's gateway is given as a path on the login origin. r4 refuses a site on another origin and never sends the token there. *(2026-12-23, ADR-137: the login grant goes to the issuer's path only, never to a site.)*
- **D-4. The own-account step happens when it is needed.** The first run at a site that needs the person's own account offers the registration in place: ssh host, key, Slurm account, project link. It is the same ADR-112 procedure, run by the person in their own terminal. The person types the Slurm account; r4 never guesses or fills it in. An agent is told the command and cannot run it. `r4 hpc add` and `r4 hpc link` stay.
- **D-5. Models do not depend on the site.** Endpoints of every site the caller may use, and the person's own model sources, can be named from any session (`model@source`). Choosing a site never changes the model.
- **D-6. A project allows its own providers.** A project carries a list of allowed providers. A `sensitive` project may use a public provider when its host is on that list; everything else stays refused.
  - Only the project owner or an admin changes the list, with a typed confirmation, and each change is audited (who, project, host, added or removed).
  - An entry is the provider's exact host, not the source's name, so a name cannot be pointed elsewhere. Same rules as the institutional list: no wildcard, no suffix match, no userinfo.
  - The class stays `sensitive`. Other uses of the class (external literature search, for example) do not change.
  - Every gate asks one shared function: lease creation, both proxy checks, the site-model relay, the registry route and r4's own check. A list that cannot be read allows nothing.
  - The site-wide institutional list stays, for providers the operator vouches for.
- **D-7. Commands.** `r4 hpc use <site>`, `r4 model source add|list|use|remove`, `r4 project sources allow|list|remove`, and `r4 status` with site, model source and project on separate lines. `r4 source …` keeps working, with the same store behind it. No second store.
- **D-8. Steps of one workflow at several sites.** The server coordinates (`StepSpec.site`, S5 of the multi-HPC plan): site-bound child jobs in the existing `depends_on` graph, after the target site's own access check. Each step runs under the person's own identity at that site. The person approves the list of sites once, before the run. A site that is down makes its steps wait or fail by name; work never moves by itself. This settles H-4 of that plan in favour of S5.
- **D-9. One server is a separate track.** H-2 to H-6 (ADR-060) go on. D-1 to D-8 do not wait for them, and the user's commands do not change when the servers merge.

## Rejected

- **Log in to every site for the user, storing one token each.** It copies credentials to solve a listing problem.
- **Wait for the single server.** It is the larger work and changes nothing the user sees.
- **Put the provider on the site-wide list.** It opens the host to every sensitive project of four sites. The person asked for the project to decide.
- **Allow a provider by source name.** Any user can give that name to another host.
- **Let every project member allow a provider.** The data belongs to the project; the owner answers for it, as for the class today.
- **A client that splits a workflow over sites.** It would be a second orchestrator and stop with the laptop (CONSTITUTION, ownership table).

## Consequences

- A role is held per site. Someone who works as an admin at several sites needs the role at each; the maintainer checks the rows before the switch.
- ADR-062's promise changes from "a sensitive project never reaches a public provider" to "only the ones its owner allowed by name".

## Proof

Each slice of the plan names its test. The record is done when, on two live sites, one login lists both, a run at each succeeds, a role given at one is refused at the other, and a sensitive project reaches an allowed provider and no other.
