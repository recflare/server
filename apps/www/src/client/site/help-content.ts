import { Gamepad2, Hammer, Heart, Info, Rocket, ShieldAlert, UserRound, Wrench } from 'lucide-react'

import type { LucideIcon } from 'lucide-react'

/**
 * Help-center content. A static, self-serve knowledge base: categories
 * and articles the player site renders at `/help` and `/help/:slug`. No sign-in, so a locked-out or
 * banned player can still read it.
 *
 * Article bodies are typed blocks (no markdown parser). Inline text in `p`/`ul`/`steps`/`note`
 * supports `[label](href)` links and `**bold**` (see `renderInline` in `help.tsx`); nothing else.
 * Keep it player-facing: never promise dates, never ask for a password.
 */

export type Block =
	| { k: 'p'; text: string }
	| { k: 'h'; text: string }
	| { k: 'ul'; items: string[] }
	| { k: 'steps'; items: string[] }
	| { k: 'note'; text: string; tone?: 'note' | 'tip' | 'warning' }
	| { k: 'code'; text: string }

export interface HelpArticle {
	slug: string
	category: string
	title: string
	summary: string
	/** Extra search terms not already in the title/summary/body. */
	keywords?: string
	/** A prominent download button at the top, wired to the matching config link (null hides it). */
	download?: 'quest' | 'pc'
	body: Block[]
}

export interface HelpCategory {
	id: string
	title: string
	description: string
	icon: LucideIcon
}

export const HELP_CATEGORIES: HelpCategory[] = [
	{
		id: 'start',
		title: 'Getting started',
		description: 'Create an account and install the game.',
		icon: Rocket,
	},
	{
		id: 'account',
		title: 'Account & sign-in',
		description: 'Passwords, sign-in errors and your account.',
		icon: UserRound,
	},
	{
		id: 'perks',
		title: 'Supporter perks',
		description: 'Plus, Supporter and VIP from the Discord.',
		icon: Heart,
	},
	{
		id: 'playing',
		title: 'Playing',
		description: 'Rooms, discovery, the store, voice and more.',
		icon: Gamepad2,
	},
	{
		id: 'fixes',
		title: 'Troubleshooting',
		description: 'Crashes, errors and known issues.',
		icon: Wrench,
	},
	{
		id: 'creators',
		title: 'Creators',
		description: 'Rec Room Studio, avatar items and inventions.',
		icon: Hammer,
	},
	{
		id: 'rules',
		title: 'Rules, reports & bans',
		description: 'Community rules, reporting and bans.',
		icon: ShieldAlert,
	},
	{
		id: 'about',
		title: 'About RecFlare',
		description: 'What RecFlare is, and quick facts.',
		icon: Info,
	},
]

export const HELP_ARTICLES: HelpArticle[] = [
	// ---- Getting started ----
	{
		slug: 'create-account',
		category: 'start',
		title: 'Create your account',
		summary: 'Accounts are made on the website, not in game.',
		keywords: 'signup register new account turnstile',
		body: [
			{
				k: 'p',
				text: 'Accounts are made on the website. The in-game "Create Account" button sends you here.',
			},
			{
				k: 'steps',
				items: [
					'Go to [the sign-up page](/signup).',
					'Pick a username (letters and digits only, up to 50 characters), then enter an email and a password.',
					"Complete the security check (Cloudflare Turnstile). If it doesn't show up, reload or turn off ad and script blockers for recflare.net.",
				],
			},
			{
				k: 'note',
				text: 'You can make up to 3 accounts per network (IP), device and Steam/Meta identity. Past that you\'ll see "too many accounts created from this network" or "account limit reached for this platform account".',
			},
		],
	},
	{
		slug: 'install-pc',
		category: 'start',
		title: 'Install on PC (Windows)',
		summary: 'Use the RecFlare Launcher, no Steam copy of Rec Room needed.',
		keywords: 'windows launcher depotdownloader cdn steam install download',
		body: [
			{
				k: 'steps',
				items: [
					'Download the launcher from the Download button on [recflare.net](https://www.recflare.net), or the PC Download channel in the RecFlare Discord.',
					'Open the launcher to start the installer and sign in with your RecFlare account.',
					'Click Install and choose where to install RecFlare.',
					"Choose a download method: **DepotDownloader** (uses your Steam account to fetch the official game files, you don't need to own Rec Room), or **RecFlare CDN** (downloads straight from RecFlare, no Steam needed).",
					'Let it finish. It applies RecFlare\'s patch, updates itself and adds a "Rec Room (RecFlare)" desktop shortcut.',
					'Press Play. Play and the shortcut start in screen mode. For VR, see the note below.',
				],
			},
			{
				k: 'note',
				text: 'For VR (SteamVR headsets), ask staff in the RecFlare Discord how to start the game in VR mode on your setup.',
			},
		],
	},
	{
		slug: 'install-quest',
		category: 'start',
		title: 'Install on Meta Quest',
		summary: 'Quest 2, 3 and 3S, through the Meta release channel.',
		keywords: 'quest 2 3 3s meta headset vr sideload',
		body: [
			{
				k: 'steps',
				items: [
					'Open [the Meta release channel](https://www.meta.com/s/h3vj6Fb6i) and sign in to your Meta account.',
					'Join the release channel.',
					'In the headset, open your Library and install RecFlare.',
					"When it finishes installing, you're ready to play.",
				],
			},
			{
				k: 'p',
				text: 'Updates come through the Meta store like any app (Library → Updates). Always run the latest version.',
			},
			{
				k: 'note',
				text: 'Prefer to install the APK yourself? See [Sideload on Meta Quest](/help/sideload-quest).',
			},
		],
	},
	{
		slug: 'sideload-quest',
		category: 'start',
		title: 'Sideload on Meta Quest',
		summary: 'Install the single APK yourself, without the Meta store.',
		keywords: 'sideload adb sidequest developer mode apk unknown sources quest install',
		download: 'quest',
		body: [
			{
				k: 'note',
				text: 'Only needed if you want the sideload build instead of the Meta store install. The APK includes everything, so there is **no separate OBB** to copy.',
			},
			{ k: 'h', text: '1. Turn on Developer Mode (one-time)' },
			{
				k: 'steps',
				items: [
					'Make a Meta developer account and a verified organization at [developer.meta.com](https://developer.meta.com) (needs phone or card verification).',
					'In the Meta Horizon phone app, open Devices → your headset → **Developer Mode** and turn it on.',
					'Plug the headset into your PC with a USB-C cable, put the headset on, and tap **Allow** on the "Allow USB debugging" prompt (tick "Always allow").',
				],
			},
			{ k: 'h', text: '2. Install the APK' },
			{ k: 'p', text: 'Download the APK above, then use either method:' },
			{
				k: 'ul',
				items: [
					'**SideQuest (simplest)**, install SideQuest on your PC, connect the headset, click "Install APK file from folder" and pick `recflare-quest.apk`.',
					'**adb**, open a terminal where the file is and run:',
				],
			},
			{ k: 'code', text: 'adb install -r recflare-quest.apk' },
			{ k: 'h', text: '3. Launch it' },
			{
				k: 'p',
				text: 'In the headset: **Library → filter Unknown Sources → RecFlare**.',
			},
			{
				k: 'note',
				tone: 'tip',
				text: "Updates: download the newer APK and install it the same way (`adb install -r` replaces it). Sideloaded apps don't auto-update.",
			},
		],
	},
	{
		slug: 'install-linux',
		category: 'start',
		title: 'Install on Linux & Steam Deck',
		summary: 'Use the RecFlare Launcher for Linux. No Rec Room Studio on Linux.',
		keywords: 'linux steam deck appimage proton executable',
		body: [
			{ k: 'h', text: 'Linux' },
			{
				k: 'steps',
				items: [
					'Download the RecFlare Launcher for Linux (link in the RecFlare Discord Linux channel). Move it out of Downloads, for example to your Home folder.',
					'Allow it to run: right-click the file, Properties → Permissions, and enable "Allow executing file as program". Then double-click to open it.',
					"Click Install and wait for the download to finish, it's large. Then click Play. The first start can take a few minutes.",
					'In the game, log in with your RecFlare username and password.',
				],
			},
			{ k: 'h', text: 'Steam Deck' },
			{
				k: 'steps',
				items: [
					'Switch to Desktop Mode: Steam button → Power → Switch to Desktop.',
					'Download the launcher in a browser (you can install Firefox from the Discover store) and move it to your Home folder.',
					'Right-click the file, Properties → Permissions, tick "Is executable", then double-click to open it.',
					'Click Install and wait for it to finish.',
					'In the launcher, go to Settings and click Add to Steam.',
					'Return to Gaming Mode. Under Non-Steam in your Library, find "Rec Room (RecFlare)" and press Play. Press Steam + X for the on-screen keyboard when logging in.',
				],
			},
			{
				k: 'note',
				text: 'Rec Room Studio is not available on Linux. If something goes wrong, open the launcher → Settings → Save logs (a file appears on your Desktop) and send it to staff with a short description.',
			},
		],
	},
	{
		slug: 'first-sign-in',
		category: 'start',
		title: 'Signing in for the first time',
		summary: 'Choose Log In and enter your RecFlare username and password once.',
		keywords: 'login link platform steam meta first time',
		body: [
			{
				k: 'p',
				text: 'Start the game, choose **Log In**, and enter your RecFlare username and password once. That links your Steam or Meta identity to your account, so next time you sign in automatically.',
			},
			{
				k: 'p',
				text: 'If you see "no linked account for this platform identity", sign in once with your username and password to link it. More messages are explained in [Sign-in error messages](/help/sign-in-errors).',
			},
		],
	},

	// ---- Account & sign-in ----
	{
		slug: 'sign-in-errors',
		category: 'account',
		title: 'Sign-in error messages explained',
		summary: 'What the common website and in-game sign-in errors mean.',
		keywords: 'error invalid password platform_auth refresh_token blocked',
		body: [
			{
				k: 'ul',
				items: [
					'**"invalid account_id or password"**, wrong username or password.',
					'**"account_id or username is required"**, both fields are needed.',
					'**"no linked account for this platform identity"**, sign in once with username + password to link.',
					'**"invalid or missing platform_auth"**, Steam/Meta sign-in couldn\'t be verified. Restart Steam or the headset and try again.',
					'**"unsupported platform; only Steam and Meta can be verified"**, that platform can\'t be used.',
					'**"refresh_token is invalid or expired"**, the saved sign-in expired. Sign in again.',
					'**"this device or network is blocked"**, usually ban evasion. If you believe it\'s a mistake, contact staff.',
					'**"too many accounts created from this network" / "account limit reached"**, see the account limits in [Create your account](/help/create-account).',
					'**"sign-in unavailable"**, a server problem on RecFlare\'s side. Check the Discord status channel and try later.',
				],
			},
		],
	},
	{
		slug: 'forgot-password',
		category: 'account',
		title: 'Forgot your password or locked out',
		summary: 'Reset it with a code sent to your email, or ask staff.',
		keywords: 'forgot reset password locked out recover account',
		body: [
			{
				k: 'p',
				text: 'If your account has an email, [reset your password](/reset-password). We email you a six-digit code, then you choose a new password.',
			},
			{
				k: 'p',
				text: 'No email on the account, or it never arrives? Contact staff in the RecFlare Discord with your username and any proof the account is yours, such as the linked Discord. Never share your password. Staff never need it.',
			},
		],
	},
	{
		slug: 'account-dashboard',
		category: 'account',
		title: 'Your account and your creations',
		summary: 'Where to change your details, and where your rooms and items are.',
		keywords: 'dashboard account create rooms inventions photos username email password banner',
		body: [
			{
				k: 'p',
				text: 'Your [account dashboard](/account) has your own settings:',
			},
			{
				k: 'ul',
				items: [
					'**Profile**, your picture, banner, display name and showcased rooms. JPEG or PNG; banners up to 8 MB.',
					'**My photos**, photos you took in game. Open one to make it private or public, or delete it.',
					'**Messages**, your in-game conversations.',
					'**Sign-in and security**, your username, email, password and two-factor sign-in. Username changes are limited and permanent. The page shows how many you have left.',
					'**Supporter perks**, link your Discord to claim perks like Studio access.',
				],
			},
			{
				k: 'p',
				text: 'It also holds what you make:',
			},
			{
				k: 'ul',
				items: [
					"**Rooms**, every room you made, unpublished ones included. Your dorm isn't listed. Upload scenes and repair a room from its page.",
					'**Avatar items**, the shirt maker, and uploading an item you built.',
					'**Inventions**, the ones you saved in the game.',
					'**Studio access**, what your account can build with RecFlare Studio.',
				],
			},
		],
	},
	{
		slug: 'two-devices',
		category: 'account',
		title: 'Playing on two devices',
		summary: 'One account can only be in a room once at a time.',
		keywords: 'two devices couldnt connect kicked title screen pc quest same account',
		body: [
			{
				k: 'p',
				text: 'One account can only be in a room once. If you\'re on PC and Quest with the same account, the second device gets "couldn\'t connect" and goes back to the title screen. Use one device at a time.',
			},
		],
	},

	// ---- Supporter perks ----
	{
		slug: 'supporter-perks',
		category: 'perks',
		title: 'Supporter perks: Plus, Supporter, VIP',
		summary: 'Given by roles in the RecFlare Discord. Claim with Discord.',
		keywords: 'plus supporter vip tokens badge discord claim verify benefits',
		body: [
			{ k: 'h', text: 'Tiers (given by roles in the RecFlare Discord)' },
			{
				k: 'ul',
				items: [
					'**Plus**, Rec Room Plus on your account.',
					'**Supporter**, a one-time 20,000 tokens plus the Supporter Badge.',
					'**VIP Supporter**, 15,000 tokens every 32 days plus the VIP Supporter Badge.',
				],
			},
			{ k: 'h', text: 'How to claim' },
			{
				k: 'steps',
				items: [
					'Have the role in the RecFlare Discord server.',
					'Sign in, open [Claim benefits](/claim) and press "Verify with Discord".',
					'The page says what was granted. Token gifts arrive as gift boxes in game.',
					'Restart the game and sign in again. The game only reads Plus when it signs in.',
				],
			},
			{
				k: 'note',
				text: "Perks follow your Discord role. If you lose the role or leave the Discord, the in-game perk is removed right away. Tokens already paid out stay yours. One Discord links to one RecFlare account. Plus given by staff isn't tied to a role.",
			},
		],
	},

	// ---- Playing ----
	{
		slug: 'rooms-and-saves',
		category: 'playing',
		title: 'Rooms, saves and official rooms',
		summary: 'Caching, owner-only room tools, and who runs official rooms.',
		keywords: 'room save cache reset delete all reccenter paintball laser tag official',
		body: [
			{
				k: 'ul',
				items: [
					'If you still see the old version after a room is updated, restart the game. It caches room data.',
					"Only a room's owner and co-owners get Reset Room and Delete All. Guests don't, to stop griefing.",
					'Official rooms (RecCenter, Paintball, Laser Tag and so on) are run by RecFlare. Bugs in them go to staff.',
					"Room owners can upload scenes and repair rooms from the room's page on the website (owner only).",
				],
			},
		],
	},
	{
		slug: 'discovery',
		category: 'playing',
		title: 'Finding rooms, events and challenges',
		summary: 'Discovery tabs, Continue Playing, events and daily challenges.',
		keywords: 'discovery for you rankings continue playing events challenges daily',
		body: [
			{
				k: 'ul',
				items: [
					'The in-game discovery tabs have rankings (top rooms), a personalised "For You" row, staff curation and community picks. Events show up there too, or at [recflare.net/events](/events).',
					'Continue Playing shows recent rooms you can get back into: your own, public ones, and rooms where you were given a role. Private rooms you were invited to once no longer stay there.',
					'The Challenges page in game lists daily objectives that give rewards. Staff set when new ones appear.',
					"You earn XP and level up by playing. The XP curve was rebalanced on purpose, and staff don't hand out levels.",
				],
			},
		],
	},
	{
		slug: 'store-tokens',
		category: 'playing',
		title: 'Store, tokens and purchases',
		summary: 'How tokens work, and what to do about a bad purchase.',
		keywords: 'store tokens buy purchase refund watch shop sale doubled',
		body: [
			{
				k: 'ul',
				items: [
					"Tokens are bought or earned in game. Old official Rec Room tokens don't carry over.",
					'The Watch store shows On Sale, Hot Right Now, New From Creators and Trending From The Community.',
					'Player-made avatar items show in the store only after staff approve them.',
					'Took tokens but got nothing, or want a refund? Contact staff with the item name and roughly when it happened. They can see the purchase record.',
				],
			},
			{
				k: 'note',
				text: '"Doubled tokens" right after a purchase is a display bug. Restart the game to see the real balance.',
			},
		],
	},
	{
		slug: 'voice-privacy',
		category: 'playing',
		title: 'Voice chat and privacy',
		summary: 'Fixing mic issues, and the "appear online to" setting.',
		keywords: 'voice mic microphone cant hear online status privacy appear offline',
		body: [
			{
				k: 'p',
				text: "Voice chat runs through RecFlare's room server. If nobody can hear you, check the in-game mic setting and your Windows/Quest mic permissions, then rejoin the room.",
			},
			{
				k: 'p',
				text: 'The "appear online to" setting (Everyone / Friends / Favorites / Offline) applies everywhere: friends lists, profiles and following.',
			},
		],
	},

	// ---- Troubleshooting ----
	{
		slug: 'server-status',
		category: 'fixes',
		title: 'Is the server down?',
		summary: 'Check the Discord status channel.',
		keywords: 'down outage status offline sign-in unavailable server',
		body: [
			{
				k: 'p',
				text: 'The status channel in the RecFlare Discord shows live server status and how many players are online. If a service shows down, or everything fails with "sign-in unavailable", RecFlare has an outage. Wait and try later.',
			},
		],
	},
	{
		slug: 'quest-crash',
		category: 'fixes',
		title: 'Quest: crashes or logs out while loading',
		summary: 'Update to the latest Quest app; a loading crash was fixed.',
		keywords: 'quest crash black screen dorm vulkan opengl loading logout',
		body: [
			{
				k: 'p',
				text: "A crash while loading the dorm (especially a new account's first load) was caused by the Vulkan graphics mode. Version 0.1.11 (versionCode 3715175) or newer runs in OpenGL ES, the mode Rec Room intended for Quest.",
			},
			{
				k: 'steps',
				items: [
					'Update the RecFlare app in the Meta store (Library → Updates).',
					'Try again.',
					'If it still crashes on the latest version, contact staff with your headset model (Quest 2/3/3S) and roughly when it happened. Staff can read the headset crash logs.',
				],
			},
			{
				k: 'note',
				text: 'Kicked to the title screen right after joining is usually the same account signed in on another device. See [Playing on two devices](/help/two-devices).',
			},
		],
	},
	{
		slug: 'pc-issues',
		category: 'fixes',
		title: 'PC: startup and launcher problems',
		summary: 'Steam errors, first-launch scans and VR vs screen mode.',
		keywords: 'pc steam failed initialize defender launcher install vr screen',
		body: [
			{
				k: 'ul',
				items: [
					'**"Failed to initialize Steam Platform"**, fixed in the 2026-10-17 patch. The game runs without Steam now. Make sure the launcher is up to date, it updates itself and the patch.',
					"**Closes during startup the first time**, Windows Defender can scan the new patch file. Launch again, it's normally fine the second time. The launcher offers a Defender exclusion when you pick the install folder.",
					'**Opens in VR instead of screen mode (or vice-versa)**, Play and the "Rec Room (RecFlare)" shortcut start in screen mode. For VR, ask staff how to start in VR mode on your setup.',
					'**Install problems**, close and reopen the launcher and try again, or reinstall it. Settings → Diagnostics shows install details staff may ask for.',
				],
			},
		],
	},
	{
		slug: 'linux-issues',
		category: 'fixes',
		title: 'Linux / Steam Deck problems',
		summary: "Won't start or crashes, check the file and collect logs.",
		keywords: 'linux steam deck crash wont start executable logs studio',
		body: [
			{
				k: 'ul',
				items: [
					'Make sure the launcher file is marked executable, and that you moved it out of Downloads into your Home folder. See [Install on Linux & Steam Deck](/help/install-linux).',
					'Collect logs: launcher Settings → Save logs puts a file on your Desktop. Send it to staff with a short description.',
					'Rec Room Studio is not available on Linux, so Studio problems there are expected.',
				],
			},
		],
	},
	{
		slug: 'known-issues',
		category: 'fixes',
		title: 'Known issues being worked on',
		summary: 'Things that are known and being fixed.',
		keywords: 'known issues in progress creator economy currency keys consumables clubs reccenter',
		body: [
			{
				k: 'ul',
				items: [
					'**Creator economy**, room currencies, keys and consumables can show empty, wrong or locked in the 2026 game. The 2026 creator tools are being rebuilt to match.',
					'**Clubs**, opening a club may show "Failed to load club details"; the missing routes are being added. Send staff the full error text.',
					'**RecCenter shop kiosks**, switched off for now, on purpose.',
					'**Rooms missing objects / looking old**, restart the game to clear the cache. Some restored official rooms are missing pieces that were never archived.',
				],
			},
		],
	},

	// ---- Creators ----
	{
		slug: 'studio-access',
		category: 'creators',
		title: 'Rec Room Studio & Avatar Studio',
		summary: 'Studio is open to everyone; Avatar Studio needs an application.',
		keywords: 'studio avatar studio unity device code blender application access',
		body: [
			{ k: 'h', text: 'Rec Room Studio (open to everyone)' },
			{
				k: 'ul',
				items: [
					"Rec Room Studio is the Unity-based creator tool in the RecFlare PC launcher. You don't need to apply.",
					'Open the RecFlare PC launcher, sign in, go to the Studio tab, and manage projects, install Unity and launch Studio from there.',
					'Studio signs in with a device code: it opens [recflare.net/device](/device), sign in there and press Allow.',
					"Uploading Studio rooms doesn't need Unity's Android Build Support. RecFlare's servers build the Quest version for you.",
					'Studio is not available on Linux.',
				],
			},
			{ k: 'h', text: 'Avatar Studio (needs an application)' },
			{
				k: 'ul',
				items: [
					'Avatar Studio lets you create custom avatar items. Once granted access, a "My Avatar Items" button appears inside Studio.',
					'Requirements before applying: Rec Room Studio installed, Blender 4.2 LTS, and the Rec Room Avatar Tools plugin for Blender.',
					'Apply in the Applications channel in the RecFlare Discord. You should get a DM with your status within a couple of days.',
				],
			},
		],
	},

	// ---- Rules, reports & bans ----
	{
		slug: 'community-rules',
		category: 'rules',
		title: 'Community rules',
		summary: 'The RecFlare Discord rules, on top of the Rec Room Code of Conduct.',
		keywords: 'rules conduct staff impersonation cheating advertising begging english',
		body: [
			{
				k: 'p',
				text: 'All members follow the Rec Room Code of Conduct and the Discord Terms of Service, plus:',
			},
			{
				k: 'ul',
				items: [
					"Respect staff. Don't ping or repeatedly DM them for help. Ask in the RecFlare Discord.",
					'No staff impersonation.',
					'No cheating or exploiting. Violations result in a permanent ban.',
					"Official downloads only. Don't redistribute RecFlare files.",
					'No advertising unrelated projects, servers or services.',
					'No begging or asking for privileges, items, ranks or staff positions.',
					'Usernames tied to well-known Rec Room creators or staff may be reclaimed or restricted.',
					'English only in public text channels, for moderation.',
					'Breaking the rules can lead to message deletion, warnings, kicks or bans, depending on severity.',
				],
			},
		],
	},
	{
		slug: 'reporting',
		category: 'rules',
		title: 'Reporting players and rooms',
		summary: 'Use the in-game report tools; staff review on the staff site.',
		keywords: 'report player room takedown moderation',
		body: [
			{
				k: 'ul',
				items: [
					'Report players in game with the normal report tools. Staff review reports on the staff site.',
					'Rooms can be reported too. If a room is taken down by staff, its owner can see the reason for the takedown.',
					"Staff don't discuss other players' reports or bans.",
				],
			},
		],
	},
	{
		slug: 'bans-appeals',
		category: 'rules',
		title: 'Bans',
		summary: 'How bans work, and who to ask about one.',
		keywords: 'ban appeal timed warning evasion blocked',
		body: [
			{
				k: 'ul',
				items: [
					'A ban is either timed or permanent. A timed ban ends on its own.',
					'To ask about a ban, contact staff in the RecFlare Discord.',
					'Ban evasion with alt accounts (same network or device) is detected and blocked ("this device or network is blocked").',
				],
			},
		],
	},

	// ---- About ----
	{
		slug: 'what-is-recflare',
		category: 'about',
		title: 'What is RecFlare?',
		summary: 'A community-run revival of Rec Room, with its own server software.',
		keywords: 'what is recflare recnet revival rec room shut down affiliation',
		body: [
			{
				k: 'ul',
				items: [
					'Rec Room (the official game by Rec Room Inc.) shut down on June 1, 2026. RecFlare is a community-run revival that keeps it playable.',
					"RecFlare runs its own server software, written from scratch, in place of Rec Room's servers: accounts, sign-in, rooms, matchmaking, chat, friends, the store, gifts, images, events and clubs. It is not Rec Room's code, and not RecFlare's.",
					"The game itself is the last official 2026 Rec Room client (PC 20260323.14, Quest 20260323.01). RecFlare adds a small patch so the game talks to RecFlare's servers.",
					'RecFlare is not affiliated with Rec Room Inc. Old official accounts, tokens, purchases and rooms do not carry over automatically. Some official rooms and items were restored from public archives.',
				],
			},
		],
	},
	{
		slug: 'quick-facts',
		category: 'about',
		title: 'Quick facts',
		summary: 'Links, platforms, builds and limits at a glance.',
		keywords: 'quick facts links platforms supported not supported build',
		body: [
			{
				k: 'ul',
				items: [
					'Website: [recflare.net](https://www.recflare.net). Sign up at [/signup](/signup); account at [/account](/account); perks at [/claim](/claim); Studio sign-in at [/device](/device); events at [/events](/events); rooms at [/rooms](/rooms).',
					'Game build: Rec Room 2026 (PC 20260323.14, Quest 20260323.01).',
					'Accounts are made on the website only; up to 3 per network, device and Steam/Meta identity.',
					'Supported: PC (Windows), Meta Quest, Linux / Steam Deck. Not supported: phones and tablets, PlayStation, Xbox and Mac.',
					'RecFlare is a fan revival, not Rec Room Inc. Nothing carries over automatically from official Rec Room.',
				],
			},
		],
	},
]

export function articleBySlug(slug: string): HelpArticle | undefined {
	return HELP_ARTICLES.find((a) => a.slug === slug)
}

export function categoryById(id: string): HelpCategory | undefined {
	return HELP_CATEGORIES.find((c) => c.id === id)
}

/** The articles most people come for, shown on the landing under the topics. */
const PROMOTED = [
	'create-account',
	'install-pc',
	'install-quest',
	'sign-in-errors',
	'forgot-password',
	'server-status',
	'known-issues',
	'supporter-perks',
	'bans-appeals',
]

export function promotedArticles(): HelpArticle[] {
	return PROMOTED.map(articleBySlug).filter((a): a is HelpArticle => !!a)
}

export function articlesInCategory(id: string): HelpArticle[] {
	return HELP_ARTICLES.filter((a) => a.category === id)
}

/** Flattened lowercase text of an article, for search. */
function searchText(a: HelpArticle): string {
	const parts = [a.title, a.summary, a.keywords ?? '']
	for (const b of a.body) {
		if (b.k === 'ul' || b.k === 'steps') parts.push(b.items.join(' '))
		else parts.push(b.text)
	}
	return parts.join(' ').toLowerCase()
}

/** Articles whose text contains every whitespace-separated term in `query` (case-insensitive). */
export function searchArticles(query: string): HelpArticle[] {
	const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
	if (terms.length === 0) return []
	return HELP_ARTICLES.filter((a) => {
		const text = searchText(a)
		return terms.every((t) => text.includes(t))
	})
}
