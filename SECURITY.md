# Security

Please do not open a public issue for a security problem. [Report it privately on GitHub](https://github.com/Pranay-Kumar-02/textora-engine/security/advisories/new) instead, with the steps to repeat it and the version (`pip show textora-engine`).

Fixes go into the newest version. Textora is made by one person in their free time, so there is no promised answer time.

## Good to know

- `textora app` can only be reached from your own computer, and refuses requests from other websites. Everyone who uses that computer can open it.
- `textora serve` asks for an API key. Put it behind HTTPS before you open it to a network.
- All organizations on one server share the dataset folder. Run one server for each if their data must stay apart.
