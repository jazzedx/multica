package composio

// VerifyConnectState reads whose account a signed connect state is for,
// without completing the handshake. A hosted credential form uses it to name
// the account and workspace before anyone types a secret.
func (s *Service) VerifyConnectState(state string) (CallbackResult, error) {
	claims, err := verifyState(s.secret, state, s.now())
	if err != nil {
		return CallbackResult{}, err
	}
	return callbackResultFromClaims(claims), nil
}

func callbackResultFromClaims(claims stateClaims) CallbackResult {
	result := CallbackResult{
		ToolkitSlug: claims.ToolkitSlug,
		WorkspaceID: claims.WorkspaceID,
		ConnectedBy: claims.ConnectedBy,
		ReturnTo:    claims.ReturnTo,
		Desktop:     claims.Desktop,
	}
	if claims.WorkspaceID == "" {
		result.UserID, result.PersonalWorkspaceID = claims.UserID, claims.PersonalWorkspaceID
	}
	return result
}
