from typing import Any

from dify_plugin import ToolProvider
from dify_plugin.errors.tool import ToolProviderCredentialValidationError

from tools.signing import connect


class VernotProvider(ToolProvider):
    def _validate_credentials(self, credentials: dict[str, Any]) -> None:
        try:
            connect(credentials)
        except Exception as e:
            raise ToolProviderCredentialValidationError(str(e)) from e
