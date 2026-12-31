package relay

import (
	"path/filepath"
	"testing"

	"github.com/CryptexIndustries/vault-web/services/internal/agentproto"
)

func TestOpenStoreDropsProtocolV1Agents(t *testing.T) {
	path := filepath.Join(t.TempDir(), "relay.db")
	st, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	approver := newIdentity(t).ID()
	if err := st.putApprover(approverRow{key: approver, sub: tokenSubject}); err != nil {
		t.Fatal(err)
	}
	for _, size := range []int{32, agentproto.SignPublicKeySize} {
		row := agentRow{key: newIdentity(t).ID(), approverKey: approver, revocationKey: make([]byte, size)}
		if err := st.putAgent(row); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.close(); err != nil {
		t.Fatal(err)
	}

	if st, err = openStore(path); err != nil {
		t.Fatal(err)
	}
	defer st.close()
	_, agents, _, err := st.load()
	if err != nil {
		t.Fatal(err)
	}
	if len(agents) != 1 || len(agents[0].revocationKey) != agentproto.SignPublicKeySize {
		t.Fatalf("agents after reopening: %v", agents)
	}
}
