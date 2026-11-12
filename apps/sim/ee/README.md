# Sim Enterprise

This directory holds Sim's enterprise features. Its code is source-available under the
[Sim Enterprise License](./LICENSE): free to read, modify and run for development and testing;
production use needs a Sim Enterprise license key.

## What the license unlocks

| Feature | What it does |
|---|---|
| SSO and SCIM | SAML and OIDC sign-in, and user and group provisioning from Okta, Microsoft Entra and other identity providers |
| Audit logs | A searchable, exportable record of who did what across the organization |
| Permission controls | Permission groups that decide which blocks, integrations, models and features each member can use, plus access requests |
| Data retention | Policies that expire logs, runs and files on your schedule |
| Data drains | Continuous export of logs and audit events to your own storage or SIEM |
| PII redaction | Retention policies that mask personal data in stored runs and logs |
| Security policies | Session lifetime, idle timeout and sign-in rules |
| Whitelabeling | Your name, logo, colors and links in place of Sim's |
| Usage monitoring | Spend and usage per member across the organization |

Everything else in this repository, including organizations, members, roles, workspace forks and
the workflow engine, is open source under Apache-2.0 and needs no key.

## Getting a license key

Email **ee@sim.ai** with your company, deployment size and the features you need. We send a key
for the deployment. Trial and non-production keys are available on request.

## Installing it

Set the key on the app (and on its workers, which run the same code):

```bash
SIM_LICENSE_KEY=sim_ee_v1.…
```

The key is checked offline at startup, so air-gapped deployments work. Each licensed feature then
runs when the key grants it; its own flag (for example `SSO_ENABLED=false`) can still switch it
off. `ENTERPRISE_ENABLED` turns on only the free features. The startup log reports the licensee,
the granted features and the expiry date, or why a key was rejected.

A key keeps working for 14 days after it expires, so a renewal never interrupts you. After that
the licensed features switch off; no data is deleted, and they return as soon as a new key is set.

On Sim Cloud (sim.ai) these features come with the Enterprise plan; no key is needed.

## For Sim staff

Keys are Ed25519-signed tokens (`packages/deployment-config/src/ee/license-key.ts`), verified
against the public keys in `packages/deployment-config/src/ee/license-public-keys.ts`. Mint one with:

```bash
bun run apps/sim/scripts/mint-license-key.ts --licensee "Acme Inc" --features sso,scim,auditLogs --expires 2027-11-30
```

The signing key never enters the repository. To rotate, add the new public key under a new id,
mint with it, and remove the old id once every key it signed has expired.
