# RecFlare

<img src="docs/banner.png" alt="RecFlare" width="1063" />

![badge](https://github.com/recflare/server/actions/workflows/test.yml/badge.svg?branch=main)

RecFlare is a scalable implementation of RecNet — the Rec Room backend — built on
Cloudflare Workers. It implements the network services the Rec Room client talks
to — accounts, auth, rooms, matchmaking, economy, chat, notifications, and more —
each as an independent Node.js Worker on their own subdomains, just how RecNet was.
It also runs the website and a staff panel, and supports Rec Room Studio: sign-in
from the editor, room builds, and Studio rooms served to the game.

> ⚠️ **Disclaimer:** This is an unofficial, fan-made project for preservation and
> experimentation. It is not affiliated with, endorsed by, or connected to Rec
> Room Inc. "Rec Room" is a trademark of its respective owner.

## Why?

There are already so many multiplayer clones, why?

1. None of them are fully open source (some had leaks of old code).
2. None of them run on microservice architecture, most on a single server.
3. None of them had unit tests, so servers are constantly buggy.
4. "Upgrading the server" is not sustainable plan for growth.
5. This was fun (sort of). The goal was to build a project that everyone could use. No gatekeeping or viruses.

# Infrastructure

RecFlare uses a true microservice architecture which is infinitely scalable
and could support the same number of concurrent users as the original game. It
will never run out of CPU, memory, or disk space.

Of course, cloud services cost money. That's the only limitation. So we'll see!

And being truly open source means that this project should have more eyes on it,
resulting in bugs getting fixed faster. I hope.

## Game client

See [RecFlare Client](https://github.com/recflare/client) for the official RecFlare build,
which downloads the game and patches it for you.

These game builds are supported:

| Build      | Client version | Manifest              | Support                                                                                          |
| ---------- | -------------- | --------------------- | ------------------------------------------------------------------------------------------------ |
| `20230414` | `20230414`     | `7859140924515540835` | **Default**, official — the 2023 build the rest of the stack targets                             |
| `20250718` | `20250718.01`  | `1151455856673601091` | **Beta**, official — use the [patch-2025](https://github.com/recflare/patch-2025) patch          |
| `20260323` | `20260323.14`  | `8867414017562658247` | Official, in staged rollout — use the [patch-2026](https://github.com/recflare/patch-2026) patch |
| `20250424` | `20250424.01`  |                       | Alpha                                                                                            |
| `20231207` | `20231207`     |                       | Alpha                                                                                            |
| `20230616` | `20230616`     |                       | Alpha                                                                                            |

A build is the `YYYYMMDD` date of the client version; the `.NN` after it is a same-day
point release and is ignored everywhere, so `20250718.01`, `20250718.2` and `20250718`
are all the beta build and share game sessions.

Alpha builds get past the version check and largely work, but expect protocol
differences: nothing else in the stack targets them. Any other client version may expect
different endpoints and response shapes and is not supported.

The table is the default. An operator narrows it with `RECFLARE_SUPPORTED_GAME_VERSIONS`
in `.env` (a build left out is told to update and refused a sign-in, which is how players
are moved to a newer build), and `RECFLARE_ROLLOUT_GAME_VERSIONS` names the builds under
staged rollout to Discord supporters — `20260323` by default, `off` to open it to
everyone (`RECFLARE_TACHYON_ROLLOUT_GAME_VERSIONS` keeps a build on the rollout voice
servers past that). See `.env.example`.

Generally speaking any client that effectively rewrites the nameserver with the
right mods can be used with this server:

- 2023: [RecNet Plugin](https://github.com/recflare/patch) (PC), [RecFlare Quest](https://github.com/recflare/quest) (Quest)
- 2025: [patch-2025](https://github.com/recflare/patch-2025)
- 2026: [patch-2026](https://github.com/recflare/patch-2026)

## Services

See [SERVICES.md](SERVICES.md)

## Deploying

Want to run it yourself? See [DEPLOYING.md](DEPLOYING.md)

## FAQ

### What year is this for?

2023, 2025 and 2026. Only specific builds of each are supported, at varying quality — see
the table in the "Game client" section above. Other clients may not work.

See the "Game client" section above for instructions on how to modify a client to connect to this server.

### Can I run this locally on my PC?

It's not currently supported. But theoretically, you could.

See "Run the development microservices" in [DEPLOYING.md](DEPLOYING.md). It may be possible later as Wrangler will mock remote services. YMMV for now.

### Can I use this to make my own server?

Yes, that's the point. See [DEPLOYING.md](DEPLOYING.md)

### Is there an admin panel?

Yes, the server comes bundled with a web panel for staff (moderation, bans and more), served by the `www` worker alongside the player website, with more functionality being added.

There are also [CLI tools](CLI.md) you can use for admin tasks like granting roles.

### Can I copy this project and modify it?

Yes, see the [LICENSE](LICENSE).

I would love if you contributed your changes back.

### Why a monorepo?

The services share types, auth logic, and tooling, so keeping them in one repo
keeps those in sync: `pnpm` workspaces share dependencies, `@repo/` packages
share code, Turborepo runs build/test/lint with a single cached task graph, and
cross-service changes land in one atomic commit.

This makes it easier to deploy the whole stack at once or a smaller selection
of microservices to avoid downtime events.

## Credits

I started this soon after the official servers shut down when I saw there were
only monolithic servers usually running on one server. I could only see the
request shapes coming from the game client. I used many different projects as
resources to get response shapes, logic examples, enums, etc. They all had
missing pieces. Again, another reason to come together on one project and
stop gatekeeping.

- [CannedNet](https://github.com/CannedNet/CannedNet)
- [DorkNet](https://github.com/DorkSquadRR/DorkNet)
- jordanparki7's postman collection of RecNet APIs which is gone for some reason.
- Leaked C# projects I won't list (for response shapes)
- Claude and my [wire shapes skill](https://github.com/recflare/skills/blob/main/.claude/skills/wire-shapes/SKILL.md)
