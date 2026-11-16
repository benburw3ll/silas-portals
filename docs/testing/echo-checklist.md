# Echo checklist

The owner's ten-minute check that an Echo pairs with the hub's Matter bridge, switches a hub switch by voice, and speaks a saying the hub triggers (ADR-0034). It also settles the one point no vendor page confirms: whether a routine on the Echo's side fires on a bridged contact sensor. Run it once the Echo portal (#493, with sayings from #494) is in the installed build, and again after a Windows network change.

You need: the hub, your phone with the Echo's companion app, on the same home Wi-Fi (not a guest network), and an Echo in earshot.

## 1. Before pairing (once)

- [ ] **Switch the portal on:** in the hub, open the Widgets page and switch on **Echo**. The hub restarts its core by itself.
- [ ] **The firewall prompt:** if Windows asks whether Silas Portals (or Node.js) may communicate on networks, tick **Private networks** only, leave **Public networks** unticked, and choose Allow. If the prompt went away without an answer: Windows Security, Firewall & network protection, "Allow an app through firewall", then Silas Portals with Private ticked and Public not.
- [ ] **IPv6 is on:** Settings, Network & internet, then Wi-Fi (or Ethernet), then your network's hardware properties: an "IPv6 address" or "Link-local IPv6 address" is listed. If none is, open Control Panel, Network Connections, right-click the adapter, Properties, and tick "Internet Protocol Version 6 (TCP/IPv6)".

## 2. Pair

- [ ] In the hub, open the **Echo** portal and press **Pair**. A QR code and a manual code show for 15 minutes.
- [ ] In the companion app: Devices, the **+** button, Add Device, then the Matter option, and scan the QR (or type the manual code). If the app warns that the device is not certified, continue: a home-made bridge is not.
- [ ] The app finds the bridge and its devices. The hub's Echo portal shows one paired controller and closes the QR.

## 3. One switch (your voice switches the hub)

- [ ] In the Echo portal, add a switch and give it a short, easy name. It appears in the companion app as a plug (rename it there if the app named it differently).
- [ ] Say "turn on" and the switch's name. Within a few seconds the switch shows **on** in the hub. Say "turn off": it shows **off**.
- [ ] On the Automations page, switch on **When a switch turns on, send an alert** and pick that switch. Say "turn on" and its name: the alert comes on Telegram, and the Automations page shows the run.
- [ ] In the Echo portal, turn the switch off with its toggle: the companion app shows it off too, and no alert comes.
- [ ] The Echo portal lists the paired controller (its name and vendor number) and no pairing code.

## 4. One saying (the hub makes the Echo speak)

- [ ] In the Echo portal, add a saying with a short name. It appears in the companion app as a contact sensor.
- [ ] In the companion app, make a routine: when that sensor **opens or closes** (set both triggers), the action "Alexa says" with your own words, from the Echo that should speak.
- [ ] In the hub, press **Say** on the saying. The Echo speaks within about 10 seconds.
- [ ] Wait 30 seconds and press **Say** again: it speaks again.
- [ ] If it speaks twice for one press, remove the "closes" trigger and try once more.

## 5. When the app finds nothing

- [ ] The phone is on the same Wi-Fi as the hub, not a guest network, and the phone's VPN is off.
- [ ] The firewall step above is done, for **Private** networks, and the home network is set to Private in Windows (Settings, Network & internet, your network's properties, "Private network").
- [ ] IPv6 is on (step 1).
- [ ] **Several network adapters:** the Echo portal lists the adapters the bridge advertises on. If the hub has more than one (Wi-Fi and Ethernet, a VPN, a virtual switch), pick the one your home network uses in the portal's adapter setting, then press **Pair** again.
- [ ] The router has no "client isolation" or "AP isolation" on for the home Wi-Fi, and it passes multicast (mDNS) between devices.

## 6. Write down what happened

Put these lines in a comment on #492 (or tell Silas), so the fallback is decided from facts:

- Paired: yes / no (and which step of section 5 fixed it)
- The switch by voice: works / does not
- The saying: the routine fired on **open** / on **closed** / on both / never; seconds until the Echo spoke
- The second press after 30 seconds: spoke / did not

If the routine never fires on the contact sensor, the fallback in ADR-0034 (decision 11) applies: sayings become plugs the hub turns on, and the routine runs on "turns on".

## To stop or start over

In the Echo portal, **Forget pairing** (it asks first): the bridge forgets every controller and makes a new code. Then remove the bridge's devices in the companion app, or the app keeps them as unresponsive. Switching the portal off on the Widgets page closes the bridge on the network.
