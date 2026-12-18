# Azure hosting for always-on Herdr development

Research checked on 17 December 2026 for
[Research Azure hosting requirements for always-on Herdr development](https://github.com/erikfors/herdr-app/issues/37),
informing
[Always-on remote development host using existing Herdr core and SSH](https://github.com/erikfors/herdr-app/issues/18).
This is research, not approval to provision, install, enroll devices or change services.
No subscription inventory, billing history or credentials are included.

## Recommended route

Assess an owner-approved existing SSH-capable development host first. Otherwise,
propose a Linux VM with managed storage and restricted private SSH. Keep web apps
on App Service; making their plan larger does not make it a general-purpose
development host. Size the development host for the actual builds and agents.
Burstable CPU is a cost-saving option, not guaranteed sustained build capacity.

App Service manages application containers and can replace or restart them.
Container-management SSH is not equivalent to an ordinary durable SSH host.
Custom-container persistent storage must be configured explicitly; files outside
persistent storage are not durable project storage.

- [Microsoft: App Service plans](https://learn.microsoft.com/en-us/azure/app-service/overview-hosting-plans)
- [Microsoft: custom containers](https://learn.microsoft.com/en-us/azure/app-service/configure-custom-container)
- [Microsoft: Linux App Service FAQ](https://learn.microsoft.com/en-us/troubleshoot/azure/app-service/faqs-app-service-linux-new)

## What survives

The remote core owns programs, terminal history and files. Closing or disconnecting
the desktop does not end those programs while the remote host and core remain up.
On systemd Linux, Herdr tries to enable user lingering and warns when logout can
stop the core. Enabling lingering is a separately approved host change.

Logout protection, boot startup and process recovery are different:

- Lingering protects the user manager against logout; approve and verify the
  actual core startup mechanism separately.
- A reboot loses running processes. A recovered `hc run --keep` program starts
  a fresh shell, not the interrupted task.
- Conversation resume belongs to each agent runtime and must be checked separately.
- Core sessions separate state, not account permissions. Use an unprivileged
  account and never expose a raw core socket.

Revision-bound sources:
[machines](https://github.com/herdrdev/herdr-core/blob/6ce331dae738ad75d4076c385945aeb214ae5520/docs/machines.md),
[README](https://github.com/herdrdev/herdr-core/blob/6ce331dae738ad75d4076c385945aeb214ae5520/README.md),
[security](https://github.com/herdrdev/herdr-core/blob/6ce331dae738ad75d4076c385945aeb214ae5520/docs/security.md).

## Versions, installation and access

Choose compatible desktop, core and phone releases before installation. Review
the official installer and verify the resulting version. Adding a machine can
offer to install or update its core; do not treat that prompt as prior approval.
The approved remote-machine route is `hc machine add user@host --name devhost`.
The host needs headless herdr-core, not a Linux desktop environment for the GUI.

For private access, compare ordinary SSH keys over Tailscale or another VPN with
Tailscale SSH. Scope access to the intended identity, devices and unprivileged
account; verify host keys and recovery access. Do not broadly expose SSH or
agent terminals. A private VM also needs an explicit outbound connectivity
design; account for any NAT, public-IP or other networking costs.

Azure Bastion is another option, but native-client access requires Standard or
higher and adds cost. Its desktop and phone route must be verified, not assumed.

The official Herdr phone app connects directly to core over SSH, including VPN
routes. It is not Herdr TUI. Actual version compatibility, the intended shared
session, spaces and custom desktop-layout scope remain checks in
[Reuse Herdr's official mobile app for remote viewing and steering](https://github.com/erikfors/herdr-app/issues/17).

- [Herdr mobile](https://herdr.dev/mobile/)
- [Tailscale SSH](https://tailscale.com/docs/features/tailscale-ssh)
- [Microsoft: Bastion native client](https://learn.microsoft.com/en-us/azure/bastion/native-client)

## Storage and recovery

Keep repositories, core state and required runtime configuration on persistent
managed disks, never temporary storage. Git does not back up uncommitted work or
runtime conversation state. Protect backups because terminal output and runtime
state can contain secrets.

Agree retention, maximum acceptable data loss and recovery time before selecting
backup. VM backup or disk snapshots can restore data, not live processes. Prove
an isolated restore including required data disks and configuration. Never reboot
an existing shared host just to demonstrate recovery.

- [Microsoft: disk types](https://learn.microsoft.com/en-us/azure/virtual-machines/disks-types)
- [Microsoft: backup and recovery](https://learn.microsoft.com/en-us/azure/virtual-machines/backup-recovery)
- [Microsoft: selective disk backup](https://learn.microsoft.com/en-us/azure/backup/selective-disk-backup-restore)

## Costs and benefit restrictions

An illustrative East US Linux B2s compute rate is $0.0416/hour. At 730 hours,
compute is $30.37. One E10 LRS Standard SSD example adds $9.60, giving
approximately $39.97/month before disk operations, backup, networking, taxes,
other disks and agent/model inference. This is a public retail example, not a
subscription-specific quote or a suitable size for every workload.

Deallocating outside working hours reduces compute billing, but is not always-on.
A guest shutdown alone does not stop allocated compute charges. Budgets alert;
they do not stop consumption. Include existing subscription services and reserve
headroom rather than spending an entire allowance on the VM estimate.

Visual Studio monthly-credit offers are for individual dev/test, not production.
Microsoft's published terms reserve the right to suspend an instance running
continuously for more than 120 hours. Exhausting credits with the spending limit
enabled can suspend services for the remainder of the benefit period. Such a
benefit is not a reliable guarantee of unrestricted 24/7 hosting. Confirm the
actual offer and terms privately before choosing this route.

- [Microsoft: retail price API](https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices)
- [B2s compute meter](https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Virtual%20Machines%27%20and%20armRegionName%20eq%20%27eastus%27%20and%20armSkuName%20eq%20%27Standard_B2s%27%20and%20priceType%20eq%20%27Consumption%27)
- [E10 storage meters](https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Storage%27%20and%20armRegionName%20eq%20%27eastus%27%20and%20priceType%20eq%20%27Consumption%27%20and%20contains(meterName,%20%27E10%27))
- [Microsoft: VM billing states](https://learn.microsoft.com/en-us/azure/virtual-machines/states-billing)
- [Microsoft: budgets](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/tutorial-acm-create-budgets)
- [Microsoft: Visual Studio credit terms](https://azure.microsoft.com/en-us/pricing/member-offers/credit-for-visual-studio-subscribers/)

## Setup sequence after exact approval

1. Select an existing host or an explicitly approved new VM, OS, region, size
   and complete spending proposal. Confirm offer restrictions and available quota.
2. Approve persistent storage, backup/restore objectives, private connectivity,
   outbound access, recovery access and an unprivileged runtime account.
3. Install approved core and toolchain versions. Authenticate runtimes on that
   host without copying private credential files into issues or defaults.
4. Approve and configure logout lifetime and boot startup separately.
5. Add the remote machine on the desktop. Run a disposable job, disconnect the
   desktop and prove the same remote job continues.
6. Connect the phone to the intended core session and verify supported controls.
7. On an isolated approved host, test reboot recovery and each agent's supported
   conversation resume separately; do not promise process survival.
8. Prove isolated backup restoration, access revocation and resource controls.

## Decisions still open

Host selection, region/data boundary, complete spending ceiling, workload sizing,
private access and recovery route, disk/backup policy, exact compatible versions,
and approved startup mechanism remain owner decisions. The research question is
answered; the setup goal is not resolved or authorized.
