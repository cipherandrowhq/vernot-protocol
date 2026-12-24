# Privacy

The plugin signs the tool name, arguments and result you give it inside your own Dify plugin runtime and returns the
signed records to your workflow. It stores nothing.

Without a VERNOT Cloud API key it makes no network request.

With one, it sends VERNOT Cloud (Cipher & Row, `api.vernot.dev`) your agent's public key, a proof that you hold the
private key, and for each record a SHA-256 digest and its signature. Tool names, arguments and results are not sent, and
neither is the private key. See https://cipherandrow.com/privacy.

Questions: support@vernot.dev.
