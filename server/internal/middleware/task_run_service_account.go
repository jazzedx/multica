package middleware

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

// serviceAccountChecker reports whether a user is a workspace service
// account. It is part of memberGetter, so every getter a run's role is
// judged with can tell.
type serviceAccountChecker interface {
	IsServiceAccountUser(ctx context.Context, userID pgtype.UUID) (bool, error)
}

// runtimeOwnerIsService reports whether the run's runtime belongs to a
// workspace service account. Such an owner is a shared machine, not a person
// behind the run, so its role neither caps nor sets the run's role.
func (run TaskRun) runtimeOwnerIsService(ctx context.Context, q serviceAccountChecker) (bool, error) {
	if !run.RuntimeOwnerID.Valid {
		return false, nil
	}
	if run.roles != nil {
		run.roles.mu.Lock()
		cached := run.roles.serviceOwner
		run.roles.mu.Unlock()
		if cached != nil {
			return *cached, nil
		}
	}
	isService, err := q.IsServiceAccountUser(ctx, run.RuntimeOwnerID)
	if err != nil {
		return false, err
	}
	if run.roles != nil {
		run.roles.mu.Lock()
		run.roles.serviceOwner = &isService
		run.roles.mu.Unlock()
	}
	return isService, nil
}

// withServiceOwner records whether the runtime owner is a workspace service
// account when the caller already read it, so the run does not look it up
// again.
func (run TaskRun) withServiceOwner(isService bool) TaskRun {
	if run.roles != nil {
		run.roles.mu.Lock()
		run.roles.serviceOwner = &isService
		run.roles.mu.Unlock()
	}
	return run
}

// HumanPeople is People without a runtime owner that is a workspace service
// account: the people whose permissions a run on a self-hosted machine
// carries, the same people as on one of their own computers.
func (run TaskRun) HumanPeople(ctx context.Context, q serviceAccountChecker) ([]pgtype.UUID, error) {
	people := run.People()
	isService, err := run.runtimeOwnerIsService(ctx, q)
	if err != nil || !isService {
		return people, err
	}
	out := make([]pgtype.UUID, 0, len(people))
	for _, person := range people {
		if person != run.RuntimeOwnerID {
			out = append(out, person)
		}
	}
	return out, nil
}
