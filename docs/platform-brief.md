# Platform brief (Emir, 2026-11-12)

The source of truth for the Platform rebuild, the repo cleanup and the frontend guardrails, kept verbatim as Emir wrote it. Read it top-down: later sections build on names defined earlier. Before changing a page or an EMCN component, re-read the section that covers it.

How this brief maps to work, and which decisions came after it, lives in [platform-plan.md](platform-plan.md). Where the two disagree, this brief wins unless the plan records Emir's later decision.

---

The idea behind this branch was to create a new platform with new modules and carry through the features and modules that were successful in the old platform, and in the process, consolidate the design system and come up with one really streamlined system. 

In the previous platform, the platform was completely disjoint. There were custom styling elements, components, and completely random artifacts that didn't at all align with the rest of the platform. 

In this new system, we must restrict the codebase from even compiling if someone violates the constraints we set. 

To set guardrails on my team, we will create: 

Consolidated readmes and agents.md that will govern the code structure, design system, and implementation process for anything that touches the frontend code. We will delete conflicting readmes and instructions and trim down to just one file for all the frontend or whatever is current best practice. I heard less is better in todays instructions, but research the latest. 

Consolidated skills to inform the developers or automatically get invoked once users are touching the platform code. We will delete conflicting skills and trim down the skill list for anything related to platform, styling, or frontend code to best practices. 

Linters or compiler-level blockers to ensure nobody can push any code that fails the check and references back instructions or makes it impossible for someone to get around my ruleset without changing the actual rules. 

We will develop these out in this session. I don't have all the answers now, but I have about 80% of the ideas already. So we will develop out the framework, and fill in the gaps throughout this session. Initially, we want to audit the whole codebase, skills, readmes/agent instructions, and linters/checks/tests. 

First, let's clean up the codebase. Consolidate .agents or .claude or .claude-plugin or .cursor. I'm not sure what we can consolidate from .husky and .github and .turbo. Just clean up and delete anything unnecessary or consolidate them. Nobody uses cursor anymore, so we can delete those instructions. For the others, delete/consolidate directories as much as we can. 

Going into apps, ensure desktop is really lightweight and just has only necessary changes relative to the main sim app. Not much should be different, really only how we handle spacing on the sidebar and the fact that there's a browser and a terminal. Other than that, the platform and the desktop should be very close and the codebase should be very clean to support both instead of adding any unnecessary styling re-writes. 

In Sim, delete /platform and move all code into app. I'm seeing a blog in content in the sim app that should likely be deleted. If you look at GitHub or check my local landing repo, we're migrating out all of the landing assets and content into the new landing repository. So we can delete all landing elements here from the sim app. Let's do that in this pass. Obviously, things like integrations that are referenced in the platform should stay where they are. Everything else that exists purely on the landing should be deleted. Ensure all of that is in some file that we can reference later. I think the landing repo has like an old file as reference with the old landing items. If not, we can just add a directory on the same level as sim and landing in my computer and dump in this landing content. If landing does have it, then just ensure it's all the latest content please. 

Importantly, I want /sim to follow NextJS latest best practices from NextJS latest documentation. We need to ensure things are clean and best practice. 

A part of this will also be solidifying our enterprise offering that's public in our open-source repository. 

Part of the platform is closed-source (the agent/chat API), part of it is source-available (SSO and governance), and part of it is open-source (Apache 2.0). 

I want to make that distinction very clear and how to obtain each one of these things in the source license and also in the ee repo. 

The ee repo should gate all the enterprise modules and it should list exactly what people get from the enterprise license:

SSO, Audit Logs, Permission Controls, Data Retention Policies, PII redaction, Data Drains, Security Policies (I'm not sure if I'm missing anything or if my categorization is incorrect) but make sure you look through this and come up with something that makes sense. Maybe some of these things we should include by default since we are sunsetting workspaces and everyone in Sim will default be in an organization. So maybe enterprise should only include SSO and Audit Logs? Or should these other features exist in there as well? You do some research and define what it is. We need to be sure this follows best practices. Where we have to generate a key and give it to them. They shouldn't just be able to turn this on (although technically if they modify the code they can). But we need to issue a key I think is the default way people do it. I want this defined end to end including the email people use to reach out to that's separate from the main sales email. It should be like ee@sim.ai (if we're still calling this folder ee and thats best practice). 

To access the Sim chat, people will need to obtain an API key from the platform. It exists now, but it's a bit hidden. What will happen going forward is in Settings > Sim Chat users will have the ability to mint an API key to give access to their open-source repo. We will want to give them a direct link or docs/instructions in the repo on how to do it. Or just a copy for their agents to do it since I think there is a CLI action for this now. 

Audit other files in Sim. Like what's auth-migration? How about dist? What about emails? Emails can be deleted for sure. 

Enrichments should be a part of some lib folder no? Why is it here? Or maybe the lib only maps to the API routes? But it doesn't make sense why enrichments would be its own directory here. Although, we can leave it for now. It might make some sense. 

All else makes sense to me. I might just audit scripts and be sure that's actually clean and all are in use. Delete any not in use but verify they really aren't in use ever. 

Finally, audit the .env.example that people start out with and ensure that it's actually clean and best practice and contains the services that people need in Sim. 

Waleed and I's conversation about feature flagging:

```text
Emir Karabeg  [11:51 AM]
What is the point of feature flagging?

What are things we currently NEED to keep as feature flags for the new platform, given we will backfill everyone with an org
3 repliesWaleed Latif  [11:52 AM]
Most feature flags got removed, the ones we have now are because most users don’t have access to things like Sim Search, Sim links, etc
[11:53 AM]The only other reason we’d need to keep feature flags are during rollout, when something is breaking then we can’t guarantee that all pods get the latest code at the same time, so we leave it off, then turn it on once all the pods have picked up the latest code. Or when we are awaiting approvals for something and we can only use it internally in the meanwhile until its approved (Slack, Google, etc)
[11:53 AM]Outside of that, we shouldn’t really have any
```

Finally, clean up any completely empty folders I have locally. 

After that, we will move to the actual platform. All UI/UX across all of Sim will be defined by EMCN packages. 

EMCN: main
EMCN-docs: docs specific 
EMCN-auth: auth specific 
EMCN-legacy: old platform styling we are migrating over

Landing will be a completely separate repo. In this session, we will canonicalize these packages. Nothing will be allowed in here unless I (emir) include it. Nothing in the platform will be allowed to be added unless it is confirmed with EMCN styling. 

All components are correctly organized now. They must be written from scratch or preferably imported from Base UI (base ui will handle all the accessibility and functional components) and Sim will handle the styling elements. I only want names of components actually from base ui. They must be named the exact same thing. 

We also added in EMCN in Sim activity row, chart, and some other important ones. We need to delete right now and remove out things in the EMCN package that are file-specific. We can't have something like settings-section here. We can have section that can be used in many different places (including settings) but never file specific or section specific components if they are only used in specific sections.

Most importantly, we must have the most limited set of variants and attributes as possible. Also, components are not allowed to pass in their own styles. An EMCN component can never be used with a style attribute. It can only ever use strict direct attributes defined by the EMCN component. Also, strict usage are preferred to optional params. Optional means it's one-off, and the more of those we have, the more we unnecessarily complicate one component. 

Font is already defined in EMCN, which is good. Just make sure it's best practice. 

Finally, we have the styles. These are the colors and fonts and dark/light mode, etc. 

I'm seeing a lot of potential drift in the typography and styles, which concerns me. 

So here's what we'll do. We'll go platform first. I will define exactly what I need on every single page and then you will delete everything in EMCN base I didn't mention because then it's not used. We will even centrally define padding and gaps and other things, so nobody can drift in that either. 

I will now describe all of Sim. 

Landing repo contains all of the landing codebase and knowledge. Transfer out as I described or just delete from here the landing assets and components and everything related to the landing. 

The docs will reference the blocks/tools in the Sim app. We can leave the docs in the same repo, but I want the docs there to be derived from the Sim app. There should be one script that updates the docs based on blocks, tools, and triggers. All else will be written by hand or by an agent. 

The styling of the docs will be defined by EMCN-docs. EMCN-docs should be completely independent. Same with EMCN-landing (in the landing repo) and EMCN-auth. I want them to share a lot of ideas and structure and colors and components, but they should just operate independently. 

We will need to redraft the root license and just delete the ee repo if we define it there or keep it depending on what's best practice and really clean and elegant. 

Once users are signed up, an organization is created for them, or they will log into an organization and then will land on home. I will now go through the entire platform and tell you exactly what it needs to look like. You need to follow my direct instructions here. 

## Sidebar

The current padding top and padding bottom is a bit too much. Align it with padding left/right to ensure it's the same. As I go on, I will define what will be the registry in our design system that we will use 

sidebar-padding is this padding 

The ? icon and the pin icon need to be reworked. They look bad and don't align with how nice the search and sort and + are. Also, delete this open in a new tab icon. It should only ever be an arrow up right. Part of EMCN alignment is setting the same styles and thickness for all icons across the board. They should always have aligned thickness and styling for all the lines.

Change "Delete" language with archive. 

The typography is slightly off here for the elements in the sidebar. I'm not sure what it is, but it needs to be slightly thicker to align with regular platform styles. It's close, but a bit too light. Ensure this changes across the board. I want like very few styles across the board. 

Let's just set that as the default. 

I like this overflow fade. Let's set that as some style parameter in the globals or somewhere relevant i'm not sure where these things are set but let's do it. 

From the org dropdown to search and collapse and home and workspace items and chat items and profile photo and profile and ? at the bottom are all buttons. 

Buttons should have optional icon left. The user can not define the sizing it should just be always the same. Then there should be an optional icon right (of the text). There can be a options param where the user passes in dropdown menu options so it renders exactly how the workspaces and chats does on the right side with that padding and the ... and the difference on hover that when clicked opens the same dropdown menu with the same width always. Buttons can also be wrap (text-wrap) or full, meaning they take the full width of the space available as they do for some items in the sidebar. Settings and org being counter examples (and ? and search and the sidebar collapse/open). 

In menus, the user can define group or item and in the item they can define icon and text. The only other thing is destructive, which should be one style on hover that we will come back to later. Example of this is the "delete". Never pair delete with the archive icon. So here, it should be "archive" not delete. 

The hover on the dropdown should be one color that we define called hover (or something aligned with best practices). 

That will be the same color applied to hover on a button and much more to come. 

As I'm defining these names, don't take my naming convention as what you should do. You should research what is the actual name all design systems use for these things or where to place it in the repo (globals or tailwind or whatever) but you actually must follow my instructions on where its used and that theres only one. There can never be duplicates or things that define the same thing. 

There is also spacing between sections. We'll call that between-sections for now. 

Then we should define a component called section. This should be a component where you have a section and then buttons underneath. So in workspaces and chats, we will define two section components. 

Sections will have this header that has the same space between the header and the first item as it does now and then a list of buttons that are full (or wrap) depending on what the buttons say. In sidebar obviously they are wrap. 

Section headers will have this same styling and color and sizing and on the right will have options present. These options are also buttons, but they are size-sm (or small depending on what you want to call it). Here, sort and + are buttons and because they are size sm then the padding and size of icons all changes. The regular button is just default sizing and padding, etc. The section header should always have this hover effect to close the section with the chevron appearing. 

The fade opacity is also correct on the top and bottom of sidebar and it should match with that one fade opacity or whatever we defined earlier for overflow in text. That same style should apply (in terms of style and where it starts) for scrollable area in the sidebar. 

The scrollable area of the sidebar will start underneath home and above the bottom section (settings and ?). So home will always be visible. 

In the org dropdown, this is a custom component. The top left must align with the activity row styling. So the same placement of the icon and same size, the same gap between that and the text right, and then the same gap of the text top and bottom and the same colors and styling normally applied to the activity row. Invite is fine there just ensure it's a shadow button (meaning the same button with text wrap and it's a shadow-border button). Technically, shadow-border buttons can never be full so make that an attribute only available to the default button (which is just shown on hover the one thats in sidebar). 

Something we haven't yet talked about is radii. Ensure we are defining that as well. Button styling obviously a big one and probably the default. Full for some things like the profile photo. One for the org roudnedness (although that kind of aligns with the button). One for the current user input and the switch. 

Underneath, we should just have settings. Remove rename organization and change organization logo. 

The spacing between the activity bar and the setting should be the same as the spacing between items in the sidebar. Let's call that div-gap. 

Items in a div will have div-gap. As opposed to section-gap (in between sections). Now ensure that org dropdown to home and then from integrations to top of workspaces section and then from workspaces to chat has the section gap (global style remember please and named properly). 

The padding sidebar padding will apply underneath the top section (org search and collapse) and will apply also above the bottom section (settings and ?). 

The search opens up command k. These should all be default buttons and the padding around should be sidebar padding. Here's now a concept we'll call misalignment. It's where two sections are technically misaligned but it creates visual alignment because of the placement. So the search sizing we will call lg. This will likely apply to buttons and inputs. Whatever it is now, just define that (icon and text the same). The idea is that the icon and text are aligned the same relative to the default sizing in button and inputs. The gap should be the same as well. Now, the padding misalignment here means that whenever there is a button next to some text that doesn't have hover properties, we should align the icon or text with the next icon. Meaning the start of the search icon will align with the start of the home, despite the home being a button and having technically less padding x because of the button padding. 

This also goes for the bottom of the command k modal. We need to align those icons, but we will call that sm (aligned with sort and + sizing please) and aligned with the gap between buttons (div spacing or whatever we said earlier). 

Ensure the elements here have the div spacing inside the sections. 

Between sections, should be the same sidebar section spacing. Again, all this should be a part of some global system so we just import this value in instead of redefining it always. That's the whole point of this pass. Making things all the same. 

The workspaces is a section, same with chats. Top/bottom of scrollable area should have the exact same fade as the scrollable area in sidebar. Perhaps we make this a property of scrollable areas, but nonetheless, we need to define that property as a global style. 

Select obviously still on the right is great. 

For collapse/open just ensure this is best practice how its structured. The UX is perfectly fine and the UI on pages is good. 

Now on things we need to change, remove the see less and see more on sections. That is banned on sections. It should always display the full list of items infinitely scrollable. 

The sidebar at the top should be 

Home 
Integrations
People

Delete the search tab. 

Right clicking workspace button or chat button or hitting options on the right here are the options 

Workspace item in section button 

(new clean and sleek pin icon) Pin
(pencil icon aligned) Rename
(copy) Copy link
(arrow up right) Open in new tab

Chat item 

Pin 
Rename
(blue dot - this is an important color and should be the same everywhere. We can call it Sim blue or royal blue whatever is the official color) Mark unread
Copy link
Open in new tab
Archive

For workspaces, if pinned, it will replace the option icon with the pin logo. Ensure same sizing there and add that as an option for the options in the button component. For chats, it can be pinned and it can also be loading and it can also be unread. For loading, come up with a nice styling for one loader where its all one ring with and some of it is shaded one color and part of it is shaded another color. Again, ensure all colors are registered and we're consolidating colors and sizing and fontweights so that its all the same across the board. For any one design system category, there should really only be less than 5 variants. Think components, colors shades, text sizes, text fontweights, etc. Options hover > Loading / unread > pin > base (no hover). 

At the bottom, menu opens settings and sign out. 

Ensure menu only has one width and it's always just standard. This one looks really big. 

I might change that to be default and full (occupy space). If we decide on that, then this should be default (and it current looks like full). 

Help looks fine. Remove Join Slack. Remove contact support. 

In Sim for Mac OS should have the sim logo as an icon on the left. It might be tight but let's see if we can make it work it would be cool. Perhaps we can include one button special case for the sim logo to be the same height and just slightly more width than regular buttons which must be same height/width. 

I want one other button attribute instead of destructive it's like highlighted or something where it has the same red hue but instead it's blue. Make the Sim for MacOS blue. Should be capitalized m for mac right or no? Not sure but make sure thats aligned. Make that a color as when in the same section in globals as where destructive is defined (that color on hover). The text/icon changes as well so be sure to define those all together please cleanly. 

Last thing on sidebar: invite modal. 

Modals are delicate components and most of the complexity should be managed through base ui dialog or something. Or we can do it from scratch but there are always bugs like double modals or randomly closing, etc. Just be sure it's best practice. 

Current styling on this modal is good. 

Modals should have header, optional description, x on the right (normal button) 

Then modal items or elements or fields or whatever 

Form items should be pre-defined and no custom form items should ever be allowed 

Form items have label and component. Label (if its an optional form item) will have (optional) in gray styling next to the label. 

Whatever the modal header fontweight is now we will call medium. 

Let's change the labels to be base or default (no fontweight attributed). 

The spacing in between the label and component should be called section header spacing. This is the same gap thats applied from the top of a section header to the first item in the list. 

The gap from header to description should align with the home good afternoon to the company's work... that should be called text gap. 

One of those two i defined above needs to align with the activity bar component gap (thats aligned with the org name and amount of people in the org dropdown). 

The padding around current modals we'll call modal spacing. 

In between form items should be ~1.5x (or whatevers best practice) and we'll call that form spacing (in between form items). 

In modals, components will be things like email input, textarea, dropdown, combobox, button, file input, logo input. We will define more as we go. Email input is generalizeable custom component as we have it now it looks nice even error handling looks good here. Just make sure we capture the nuances here and store them as global styles to be re-used later. As you can see, even something as custom as this we need to take the sizing, styling, padding, gaps, colors, and put it in the main or global region so that it can be re-used later. Even roudedness should be full here right so we can reuse that later? Any new element that we see should be generalized in one place so that we can consolidate them and later we can adjust them all at once without having to go into the component. This is a very important part of this process. 

Let's make sure the buttons on the bottom right of the modal are just buttons. (Same sizing as existing buttons). 

Main button is a new color called primary (this current black styling and hover). Let's capture this color in globals styling now please. 

Menu is nice and glass-feeling here in the modal. Ensure this is the default styling for menus and there is only one menu component (aligned with the options menu from workspaces and chats and the ? and the setting selection in sidebar). 

Cancel is a default button here in the modal we'll call that secondary button. 

Primary button, secondary button, and tertiary button (bottom left). Users can pass in what kind of styling they want for each button (like destructive or primary or default). Border shadow is banned from being used in modals as buttons on the bottom. 

## Home 

Now we will move to home. The padding at the top until Good afternoon should be the same top and bottom and we'll call that page-y-padding. 

The padding x we'll call page-x-padding. Something to consider is responsiveness. All padding gaps we define should also have some responsiveness element associated with it, right? We can think about that on a case-by-case basis. For now, let's not worry about that. 

I think we should explicitly define the responsiveness elements so that we don't accidentally shrink modal padding on iphones or something disproportionate to the page padding. 

Now, header is the same fontweight as the modal header. Sizing is one above that. 

SM are things like section headers 

Default is button sizing and org dropdpdown and also your company's knowledge. 

Lg is invite header 

XL is page header 

Then section spacing whatever we called in between sections in the sidebar for page description to sim logo. Ensure that's the same spacing from user input to recents and then bottom of recents to home widgets. In between home widgets should be also the same gap. 

The ... is fine placement and everything its a button to a menu and the menu has a section (new component inside menu) where you can define menu section. It has a header and items. Here the header is customize home and the items. Make it aligned with the spacing on the section component please with the header and the items. Use that same gap. 

Now we have the misalignment here which is all fine. 

In the user input, as well as on this page, ensure we have that overflow opacity. 

The color in the user input needs to align with the same color as the buttons. Also the same fontweight and size please. 

Same with Build and Search. So that component is called a switch and there can be multiple items. 

Let's change it to be Build, Research, Search. 

On sim research or search, we will change the "sim" logo to have a "search" next to it on either research or search. That search will be blue like the dot we said earlier for chats. Gap will be like that font size regular spacing in between. Ensure we follow the same "sim" styling for the logo font style. 

For now, actually, delete all responsiveness. We will do a pass on that later. 

In the user input, the buttons are nicely styled and colored. Ensure the colors align (it looks like the send aligns with primary) and the other buttons on hover and select align with the default. It has rounded full. This can potentially be an attribute of a button to be rounded full. I just want to make sure the icon sizing is aligned. If not, then create a new size category for it. 

As you're doing your work as well, I want you to be writing accurate comments (non-conflicting) to also give agents in future sessions good context to reference. 

Delete upload file in the user input. 

In the +, this menu should have one attribute enabled which is search that's why the top bar shows up. It should be the exact spacing and styling as if it was a button, just the placeholder is a placeholder color (some text color we will define thats used in all placeholders from command K to user input to recents to description on pages to modal descriptions to (optional) to section headers to menu headers. Maybe even icons as well I'm not sure what's that color, but, it should all be the same. Button icons, everything. 

Button icons should just use an icon component which is one abstraction that serves icons to the entire UI. 

Using an @ or doing / also pops up a menu and typing is the search. Ensure all the same properties there and styling and fades on scroll, etc. It should be the same component thats anchored over the text in the user input. 

There are violations on the current menu. There should be no right side text on buttons, therefore there can't be a right side on menus other than icons (and that should only ever happen if its a group). Then ensure all the styling is aligned because the items in menus should be default buttons really. The only thing possible on the right side of menus is a check mark if it's not a group. That's it. If menu doesn't make sense to make it a button inside, that's fine, but i think it should be but if not then we should import that class or set of styling or something from buttons. Whatever is best practice. 

Ensure the padding top/bottom of the user input is the same and left/right we should align that with something similar or just define our own called like user input padding or something for x/y. 

Delete the feedback button on the user input. Make sure the gaps between buttons aligns with some spacing we defined so far please. Left side then + and / and right side microphone and send. All buttons. Only send is primary. 

The user input is a special component. We will re-use it, so we can make it an EMCN component. Let's make the tags a little nicer. Instead of making them gray, we will make them a bolder color and aligned with text. Make the sizing of the icons and the gap aligned with sizing and styling from the rest of the platform just ensure the cursor is perfectly aligned and we have the correct logic and abstraction for copy/paste and backspace and cut/enter, etc. 

Moving on to recents. Recents header should be a section header (so same as Workspaces). The only difference is that the items underneath is not a vertical button list, they are horizontally scrollable buttons. So set that component correctly. 

These we can pass in an attribute or property named something clean and best practice like delete or ondelete or something that aligns with base UI ideas or shadcn-like structure 

Here, the button is a default wrap button with the exact same padding, icon size, colors, etc. except when hovering over the icon it gets replaced with an x in the exact same styling as the options hover on the right side of buttons. 

In this recents list, every single one must have an icon. If it doesn't, then it should just be the www icon or the globe internet icon. Clean that one up as well right now it doesn't look so nice. 

In horizontal sections, there is still the same fade (same as all scroll areas). Just delete this chevron right and left that is there currently. And this is now a section component. 

Same spacing to the home widgets now section gap. 

These are called widgets. Let's make them a component. 

Widgets have a title (with an optional icon) that should align with button sizing and styling and colors and fontweight (right now is too strong). And the same gaps of course. 

Widgets on the right side should have a button optionally (here is the menu for times in tasks run) or in calendar its options to hide or disconnect. Ensure also we always have "Hide calendar" or "Hide email". or "Hide home". The only time it should be capitalized is with "Hide Google Calendar", but we don't have that so just note that somewhere please for menus or buttons. 

Widgets can optionally have bigtext underneath the title (like in tasks run case). That text should be xl (like page header and like the sim logo sizing). 

In calendar case it's a custom component we can define purely for rendering calendars. We must ensure then the colors and styling and text and all that for the divs are aligned with styling and global colors and spacing we already defined prior and it's just piecing them together. 

For email, it's using the activity bar. Activity bar has the logo on the top left aligned with text on the top right, that gap from top text to bottom text (imported obviously). 

Widgets should have a connect screen if requiring connection, which is a section with centered text (and no hover/chevron) which we should actually use for recents as well. You can't hide recents but in sections in section headers you can define collapsable or not (or maybe in the section you pass that attribute). Here and recents are non-collapsable. The buttons are border-shadow and this is center-aligned section. The widget connect is vertically and horizontally centered. Horizontal gap need to match also vertical gaps by importing one of those gaps we defined earlier. Probably div gap or something.

The last thing on home is that we need to delete the get started. All the logic and UI there just delete it on search. That shouldn't exist. Also right now on search there is no tasks run. There should be the same widgets as build (and same as on research and build) but research and search (sim search) should have Searches as a graph that's connected to the amount of searches they've done. In the same way tasks run maps to workflow runs, there should be a way (a hook or something) to get the amount of either search queries or search questions the user has sent through all channels. If not, build it following codebase best practices and then make that chart in the same place with the same styling. 

Something I forgot to mention with widgets is the chart component. Obviously, it needs delicate and custom styling so please align colors and whatever else like spacing as much as you can by importing as much as you can. For the fade styling and the hover element make it aligned as much as you can but you can define it in this component. 

Empty states for widgets: 

Charts should just be 0 

Connect ones should just show connect. 

That's all on home for now. 

Something that's very important, is that I'm explicitly defining each component and element. If I don't mention something, just delete it. If you're unsure, ask me. Although I'm being explicit and you should have the correct intuition from all my explanations here on exactly what to do.

For activity bars, delete the ability to have a chevron on the right. In fact, what we should do is just have selectable and non-selectable. Org dropdown is non-selectable and the right side element is a button with border-shadow styling. 

Emails is selectable with nothing on the right side. 

Connected on integrations is selectable with nothing on the right side. They should actually all be the same please. 

## Integrations 

We're going to rename this Connect

So sidebar should be 

Home 
Connect
People 

Same padding at the top to header and same header imported text styling and same with description same gaps as well to the tabs. 

Tabs is a new component we will define that follows the styling here. Just horizontal wrap default buttons in a scrollable area (overflow fade of course with no chevron right/left). 

In both Workspace pages and Connect there will be this component called control bar. This shouldn't be an EMCN component. This should just be a platform component (make sure you understand that difference). 

This platform component is called control bar. The gap between tabs and this control bar should be aligned with some gap we already defined so far that makes sense please. 

Obviously, same with underneath description to tabs should be the same as home from description to "sim" logo. 

Then theres an EMCN search component we will define. Exact styling you see here that we implemented in the control bar just ensure the color is imported and same with the gap between search and the text. Underline is a new concept here so just define that interaction somewhere globally and import it. 

Pay attention to the current alignment as well (this page doesn't have misalignment other than the activity bars). So make sure you understand that and write it down somewhere like pages like this (same as workspaces) must follow the same layout idea. 

Space between and then right side of control bar options to have different buttons or menu components. 

Now between section gap from control bar to top of connected. 

These are rows of activity divs or whatever we call them. Let's make it double-columned. 

I previously forgot to mention ensure x padding or margin whatever it is of this page is imported from globals that aligns with home. Page x margin or whatever. 

Logic here is all correct for the apps. 

Only thing that's misaligned is that "Connected" and "Available" and "Shared" and all these section headers. They should be sections. Now a new attribute arrives for double-columned sections so ensure you add that to that component. These are collapsable sections so ensure you align that. Ensure the overflow still works between the sections same as in workspaces/chats and same as now for the misalignment for hover and select styling on the activity bars or divs (whatever they are called). 

One thing we forgot to talk about is the empty states of sections. Sections should always show up (even if they don't have any items). Include text that's the same as button styling and in the exact same place with no item just have some custom text there that's akin to 

"No workspaces yet" 

or 

"No shared MCPs yet" 

something like that or something interesting please 

Same with recents 

"No recent links" 

It's not selectable it's just text in the exact same space as where the button would be (just no x padding) and the same styling as button text (imported of course). 

In app details, margin is the same x-y as pages so import that. top left is a button with left icon for going back to previous page (just put "Back"). 

Section gap then underneath should be a non-selectable activity bar with the icon of that app, the name of the app, and the description of that app. Just do that and delete any logic or styling around other people using that thing in the organization. 

Delete the background and chat item and logic there. 

Connected credentials is a non-collapsable section. Don't do the numbers just the section header with activity bars underneath the section. 

Gap and then skills underneath with the same thing. Section and then activity bars with / as the icon. 

Then same thing for agent templates. 

For agent templates, delete all templates that have more than two integrations. Delete this custom styling and strange interaction for animating left. It should just have one icon always. If its just that integration, then keep that app icon. if its that one and another, then show the other app icon. That's it. 

Ensure required is the text for empty state so we can replace this bad empty state we have now. 

Also, let's add in an option to make the section header default text instead of text sm. Then recents should be default instead of sm text section header (keep gaps the same and all other styling like colors, etc.). 

The only thing we're missing is in the row for connected credentials, on the right side, we'll have two buttons always. "Docs" and "Connect"

Connect has a menu with available options. There will always be those two buttons. If only one option available for that integration, then don't do the dropdown just open the modal for connecting that integration. 

All sections in Connect (apps, app details) should be default section header not small. Then right side it will align with the sizing of those buttons (same way small header does with small buttons). Let's make that a constraint actually. sm makes the whole header sm vs otherwise. 

I see a bug where Affinity has add API key but 1password doesn't. The logical change here is that we can always add in a credential for an app that doesnt have OAUTH or service account so make that logical change. 

Now into the connect > apps > app details > credential. Ensure the same back, no select activity row, tabs here. For the activity row, the disconnect will be on the right side as an available button with the destructive button (destructive buttons always open modals). 

Which will open a modal thats all the same just with a destructive button on the bottom right. Obviously, these colors are all centrally defined and imported. 

Same spacing here in details as modal forms. Import that gap. 

Import the gap first under the tabs to align with the section gap the in the form we have the regular gaps. 

In the form, we will have form items. These should actually be the same list of components that brought into modals. 

Label and optional params and gap and the components underneath will be all the same that we can use inside of forms. 

Forms can be onedit actions to auto-save (like we do here) or require a button (modals) to tie into modal EMCN form. 

Details, you can see credential ID is viewonly (which gives the copy in the exact same position and padding and sizing as the options in the button). 

Actually, in this case in the form we should have a gap to the save and cancel (same spacing as form items) where there is a submit that's always visible just disabled when not available). 

Disabled styling should be the same across the board. Just cursor denied. I don't want an opacity change. The only time I want an opacity change is on primary button for send and submit on modal. Unless I say otherwise, keep that always the same. 

Actually, let's add for activity rows to have multiple buttons on the right side. In credentials cases, we will have reconnect, disconnect, and invite. 

Whenever we have a list of options, let's make the most friendly on the right and most destructive on the left. So Invite on the right then reconnect in the middle then disconnect on the left. 

Invite will open an invite modal with components emails and then role (menu obviously) to replace the thing under tabs right now between details and access. 

Remove the people with access and invitations. It will be one data table (same gap section to this data table). 

New data table component. 

Search defined here alignment and right side has menus or buttons we can place as many as we want with the gap defined correctly (imported). 

Data table is well-styled here so far. Just ensure colors align and gaps align and spacing aligns with imported styling. Same with menus. Then just ensure when select all is hit, it is primary styling. Text is fine also as a right side element (2 selected). 

Remove access to the right of it (most destructive). Change access to the right of that, then all role filtering, then sorting on the right (least destructive action). Let's write down this paradigm somewhere. Should apply in most places we have lists like this. 

Ensure the items in the data table have styles similar to buttons in terms of sizing/styling and icon sizing and colors can be imported. Ensure the ... on the right side action has the same as select all but on an individual level. 

Empty state should be one row of text where we can't select the checkbox with some text that just left-aligned but vertically centered and says like "No rows" by default by pages can pass in like "No people with access yet" or something like that. 

Note that empty states should also be default states if you get what I mean (on load). 

Skills modal now we have a way to align it so good. Activity rows we can allow now to have right side text so let's keep added as well if added. We can keep the remove from skills destructive button. 

Note that only modals can have that bright red color in primary slot while everywhere else in the platform has that default button destructive where it appears only on hover. Make sure that's true. 

Templates can still go to the user input. One thing to adjust on the user input, however, is that we want to have special styling for integrations. So it should paste like Send to [Workday](sim:integration/workday) ... 

So in the user input it special renders the workday icon next to the workday text styled nicely (just like how we do the / and other items in the workspace) except workday icon or whatever integration icon is colored here. 

Skills should align now with the credential details page. Activity row, gaps and spacing, tabs, delete the made by, delete and save and invite should be aligned in activity row, data table for access list of people. 

MCPs same thing nothing novel here. However, currently in MCP it takes me to settings. We should be able to connect MCP here directly. 

Same thing with secrets here. This is bad. Look back in this PR. We created different types of credentials (before was overkill), but we need to now have a credential per app with just different types. There's one credential wrapper (I think staging has this) and it can be connected to an app or just be standalone like generic secret that can be used in certain places. However, it should be modal with fields here instead of taking me to settings. 

Then align the sorting and filtering on these connect tabs correctly. 

Keep the search logic, but hide the page for now in the sidebar. 

There are some general things I forgot to mention, like things should be so long to wrap multiple lines. If that happens, then just fade away at the end of the first line and the tooltip should display it. Then set a line limit for tooltips (I believe we already do this already, but set this per component so that we aren't wrapping text or overflowing in any component). Even modal descriptions should keep to one line and headers as well so ensure we add that to the modal EMCN component instructions. 

## Chat 

The top left should have the name of the chat in the same fontweight and size as buttons with no icon (so just default). The top of the chat padding top and bottom should align with the sidebar top/bottom of the top section. The bottom of user input padding should align with bottom of sidebar padding as well. and padding x of the chat should align with the pages x padding (same as home). 

The user input should be the same styling as the home page. Now that I'm looking at it here, it's about 2.3 lines tall. It should be perfectly 2 lines tall (both on home and on here). Again, this is a platform component not an EMCN component. It should be the exact same here and there.

The panel open/close needs to be in the exact same position, which is the same spacing from the right as the panel open is from the left when it's closed. Same styling as well please. 

The name of the chat should be centered with these sidebar open/closes on the page as well. Needs to be at the exact same height.

Right now, the right side is bugged where in the panel the spacing is not aligned. Ensure the sidebar open (when closed) has the same padding as when open on the inside, so we can copy sidebar padding for the right panel in the chat. Ensure top/bottom of right side panel is also aligned with sidebar spacing. 

In the chat, Ensure the chat messages are a bit cleaner and are more aligned with the padding on buttons or divs for messages sent. The background color also needs to be aligned with platform colors and text is default of course. Ensure the same styling applies and carries over from the user input for the icons or integrations or @ or /. That should all be in there. 

Make the gap standard between the chat message and the time notification and copy button. Ensure those are both sm (text sizing and button sizing) and color is aligned. 

By the way, these components here are chat-specific, but ensure the component structure and how we define them align with EMCN standards to make it clean and elegant. Including imported styles. 

Now for the assistant message, it's a bit broken right now. 

This assistant message above the line always needs to be "Working for ..." or "Worked for ..."

The time library we should use for all times to keep it consistent how we refer to timescale events "2m 42s" ... we already defined it I believe. 

Now, underneath worked for do a section header to first item gap. Then from that to the tool calls or text every new line needs that spacing. Then every worked for or tool call is then a collapsable header. Except for the top it expands all the tool calls and thinking text inside the assistant message. And for the tool call it expands the input and output jsons. I want you to ensure the spacing and colors and copy buttons all align there please. I want input and response to be collapseable headers as well with the copy on the right side aligning with that sizing. 

For the tool call component, i want a optional icon that can be passed through. If we're using a tool from an integration or searching through a website, it should be icon then text (same gap and styling as button). Tool calls might be a different color so then please align that but keep the icon colored. Keep sizing the same. 

Then for all the markdown text, we need to handle tables, markdown files, code, pretty much any markdown. Create a custom library that matches our platform styling to render all markdown elements in the chat really cleanly. A lot of markdown is broken right now in the chat, so please ensure the spacing and gaps are all consistent and really nice for tables, etc. and they render as sim-native components or at least same colors and styling. Like this c hat has really bad markdown as an example http://localhost:3000/o/platform-live-organization/chat/dec0de00-0000-4000-8000-c4a700000022 and same with the one with the table you can see in the local db.

Also, we want to nicely style things like links that the chat passes back, etc. So, if the chat passes back a link we should render that link icon to the left and that link in a different color right. Things like that we should do across the board to make it nice and clean and cool styling for the chat. 

At the bottom of assistant message, keep the same style as the user message (but the buttons always show and just the timestamp pops up on hover). 

Fork in a new chat needs a fork icon not a workflow icon. Make that icon clean and nice. Keep feedback dropdown and ensure that we add the switch as an option to modals. Switches can have icons (as we have already here). 

Delete the source button with the custom dropdown. 

One thing I forgot to mention is the user input adding files. This abstraction is already covered in the current platform, but basically each file should be like the recent buttons, where it has the icon then the name and it is shortened (max width). That is another attribute I forgot to mention where the buttons have full or wrap, right? But on wrap, there is a default max width. Nobody should be able to adjust that. Same with max height for things like menus (in the dropdown). So anyway, it should be a layer above the text horizontally scrollable same padding as the bottom bar with the attachments in a button wrap with the file icon or a preview and if I hover over it the x comes up and hovering over the x click to remove. Infinitely horizontally scrollable. The same happens above the chat user input message but instead it should just be stacked horizontally and wrap on a new line. Ensure the wrap of the user message (not assistant message) is best practice since it's normal for chats to wrap instead of taking the entire page. 

Finally, on the panel. If we're on desktop, then it's like the tabs we had before check paper MCP Platform: Chat or an old commit when we first implemented it. It has workspaces or terminal and then the top is browser by default with recents tab underneath. This should be the same recents tab as underneath home. I want that padding and styling to align with 

Finally, we have the panel. If you look back at the old commits we had actually good styling there. By default, it's horizontal scrolling buttons wrap with the x on the top. This is a special case maybe some attribute we add where instead of the x showing up on the icon it shows up on the right side and still the same hover effect and the x is always present. Create an attribute for that and it should still match the same other styling (max width, colors, etc.) and ensure the gap is consistent. There's a + button to the right to open a new tab and see content in the center of the screen. Then there are two buttons always on the top right for expand fully and close panel. 

Underneath that, there is a search bar. The original had it great, but import some gap here and have back, forward, refresh, search and implement a custom component here for searching and suggesting links in the same styling as the rest of the platform. on the right will be a ... as we had it previously. 

Underneath that, some gap that's aligned, and then have the same recents as underneath home. Ensure it's the same logic please. 

For this panel section as well, ensure it's the same y and x gap as the chat. They should be aligned exactly. 

In the center of the screen will be the only way to access or open other modules in the panel. We have terminal and workspaces. When someone clicks on terminal, a terminal will open. Those are activity bars obviously (text wrap though).

With workspaces, it will then show up another set of activity bars, except there should be a back button above them (aligned with sidebar sections) except the back should be a regular button not a sidebar header. 

In the activity rows, it's workspace items for that workspace like 

Workflows 
Tables
Files
Logs
Settings 

If we click on any of those, it should open that tab basically as it renders in workspaces exactly the same somehow really cleanly and take up the space of the entire tab until underneath the tab. Tab padding should be same as sidebar top section. 

On the web app (not desktop), we don't have terminal or browser. So we can hide the browser at the top and just have tabs and recents. And in the center will go straight to workspace list (with no back). 

There will be a back for clicking into a workspace and seeing the activity rows, though, so ensure that styling is really clean. 

## Workspaces 

Same padding on top and left/right and same alignment from the header text to the tabs to the control bar. 

Tabs should be (left to right): 

Workflows
Tables
Files
Knowledge bases 
Logs
Settings 

For workflows, tables, and files, the actual data underneath tabs should be a data table. 

Therefore, maybe control bar there is linked to the data table (since control bars are a property of data tables). 

Icon + text then columns ensure the text is aligned underneath and the sizing is correct. 

Ensure consistent spacing with tabs+control bar+data table (look back on other gaps we defined for those types of pages maybe in credentials where the other data table is used). 

Data tables can have a rightmost action column for just ... 

Ensure thats aligned please with the styling we defined earlier in the data table. 

Align the control bar with destructive to least (except the main action can stay on the right). 

Same thing with right clicking or hitting options on any one of the rows. Make sure it aligns with things we did in the chat. 

Data table rows should be able to support icon text icon  (or multiple) for things like being locked and being pinned. 

Instead of the action bar at the bottom, let's align it with data table styling where the actions show up at the top and there's multi-action items when selecting over rows. 

Remove icons on the left unless it's a folder. Clean up folder styling as well. It looks a bit strange atm.

So we shouldn't have like a kb icon or a workflow icon or a table icon, but we can have a folder icon. 

Logs should be the exact same thing, except pass through an attribute to not be able to select multiple rows or something. 

Delete all the dashboard logic and styling please. Align the top bar and row styling with the data table please. 

Then organize the top bar please (and don't have search so ensure that's not something we import from the data table in the logs). 

Of course, all of these are infinitely scrollable in data tables please so ensure we support that (like in the logs). 

Finally, we have settings. 

In the old codebase, settings had things like:

Teammates
Secrets (now deleted moved to conenct)
MCP tools (now deleted moved to connect)
Custom blocks
Workspace forks 
Custom tools 
BYOK
Sim Mailer (delete this UI entirely please)
MCP servers
Sim API Keys 
Sandboxes
Recently deleted 
Requests

For now, I want you to just have one page that copies over everything and dumps it into here infinitely scrolling. 

For teammates, I think that should be a separate tab in the workspace actually we can put to the left of Settings. 

Do the same thing we did for credentials tab on integrations, where we had a data table of access and then we can have an invite main action to invite new people to the workspace. 

Invite will be the modal with email input and the role in the workspace (read, write, admin). 

For the rest, style it as you would with having section headers with activity bars and then clicking into each one might go into a details page where there's a back, etc. 

Look at the old platform code to map the new styling. 

I've given you so much detail into how to specifically style each page. I want you to take these ideas and do it for files and knowledge bases and logs. 

Clicking into a file should give the back option, but we should add tabs underneath just like on some of the connect pages (i think credential details or some others). Where its like details then access. 

Maybe even the activity bar with the invite on the right side. 

For the files, we are unnecessarily constraining width. Make the width aligned with chat and the pages please on x and y. Import gaps and spacing that we've already created to fill in these sections. 

For the knowledge base, since we have this whole idea about connectors, I actually still like this right side add connectors idea. However, just ensure the gap or separation between the data table and the right side matches with spacing and styling and the styling in connectors is like buttons text wrap that onclick open modals to edit or on x open the modal to delete confirmation. I like the line that only wraps the content section, but ensure the text and gaps are all aligned. 

Logs details looks pretty good right now except the line on the left isn't text aligned it seems to be infinitely top/bottom. It should align with spacing or styling with the knowledge base connectors. 

We should add the ability to expand, contract the sidebar. It should show the cursor change and change the line color to our blue in some fade out animation that we need to define that aligns with other animation styling. Although should be some max width (minimum is the default)

Then we can do the same for the right side here for connectors and logs with some max width obviously (min is default).

These log rows need to align with activity rows or button styling for a single row and align icon and spacing and all else. It looks pretty decent right now honestly, just the colors and spacings and gap should be aligned. 

# Closing thoughts 

We still have workflow page, table page, and main settings. We will go into those later in more detail because they are highly custom to those pages. 

Everything else, we defined in great detail. You must absolutely follow my direction on everything. If you're unsure about anything, you can ask me, but you should have gotten the full spread of details for literally every pixel of the platform. 

Most importantly, we can not define new paddings or gaps or radii or colors or fades or icons or anything inside components unless I explicitly said so. 

Everything I said here is the absolute feature set of what we want in the platform. Delete it if I didn't say so. Just delete and clean up all the platform code. We can leave the apis and libs and schema and hooks intact for now. We're just concerned with the frontend and UI/UX. 

You must do exactly as I say. This document is meant to be read top-down. 

Importantly, you should save this entire prompt in the codebase somewhere. 

Therefore, when you're working through it you can always reference back to what I said here. 

You must first research the entire codebase, nextjs latest docs and best practices for component structure and organization, and see the other references I said. Then review this prompt top down and split out into implementation sections. 

/goal you must keep working until every single page (with the exception of workflow page, org settings, and table page for now) is aligned exactly with how I wrote it here in this prompt. 

You must not stop until we've centrally defined all styles, each category is consolidated to 6 or under (categories being raddi, color section like red or something, typography, fontweights, sizes, animations etc.), components are cleanly defined based on every single attribute and variant and constraint I gave here (what I said and nothing more unless its implicitly needed) and every single page only imports components and these centrally defined styles from the global design system so that we don't custom define anything here. 

It should be maximally organized and defined super neatly and each page should follow the correct spacing and gaps as we defined here and colors and sizing, etc. 

You must not stop until we get this all correct and the code is completely clean. Ensure there are no skeletons or anything I didn't explicitly say. Loading states default should just be empty state (as I defined for each component). 

Please be extremely careful and digest each word of what I said. The agents must reference back what I said before implementation on each section and understand very cleanly how it works now and what I said to move it from what it is now to what I want it to be.
