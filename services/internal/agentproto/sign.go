package agentproto

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"errors"

	"github.com/cloudflare/circl/sign/mldsa/mldsa65"
)

// Public keys and signatures put Ed25519 first, then ML-DSA-65. Both
// signatures must verify over the same input. ML-DSA-65 uses hybridContext.
const (
	SignPublicKeySize = ed25519.PublicKeySize + mldsa65.PublicKeySize
	SignatureSize     = ed25519.SignatureSize + mldsa65.SignatureSize
	RelayIDSize       = sha256.Size
)

var (
	hybridContext  = []byte("cryptex-agent/v2 hybrid")
	relayIDContext = []byte("cryptex-agent/v2 relay id\x00")
)

// SigningKey is a hybrid Ed25519 and ML-DSA-65 key pair.
type SigningKey struct {
	ed     ed25519.PrivateKey
	pq     *mldsa65.PrivateKey
	public []byte
}

// NewSigningKey returns a fresh random key.
func NewSigningKey() *SigningKey {
	edSeed := make([]byte, ed25519.SeedSize)
	pqSeed := make([]byte, mldsa65.SeedSize)
	rand.Read(edSeed)
	rand.Read(pqSeed)
	k, _ := SigningKeyFromSeeds(edSeed, pqSeed)
	return k
}

// SigningKeyFromSeeds restores a key from its Ed25519 and ML-DSA-65 seeds.
func SigningKeyFromSeeds(edSeed, pqSeed []byte) (*SigningKey, error) {
	if len(edSeed) != ed25519.SeedSize || len(pqSeed) != mldsa65.SeedSize {
		return nil, errors.New("signing seeds must be 32 bytes each")
	}
	pqPublic, pq := mldsa65.NewKeyFromSeed((*[mldsa65.SeedSize]byte)(pqSeed))
	ed := ed25519.NewKeyFromSeed(edSeed)
	public := append([]byte(ed.Public().(ed25519.PublicKey)), pqPublic.Bytes()...)
	return &SigningKey{ed: ed, pq: pq, public: public}, nil
}

// PublicKey is the combined public key.
func (k *SigningKey) PublicKey() []byte { return k.public }

// Sign uses randomized ML-DSA-65, as FIPS 204 recommends.
func (k *SigningKey) Sign(msg []byte) []byte {
	sig := make([]byte, SignatureSize)
	copy(sig, ed25519.Sign(k.ed, msg))
	if err := mldsa65.SignTo(k.pq, msg, hybridContext, true, sig[ed25519.SignatureSize:]); err != nil {
		panic(err) // only fails for a context over 255 bytes or no randomness
	}
	return sig
}

func verify(publicKey, msg, sig []byte) bool {
	if len(publicKey) != SignPublicKeySize || len(sig) != SignatureSize ||
		!ed25519.Verify(publicKey[:ed25519.PublicKeySize], msg, sig[:ed25519.SignatureSize]) {
		return false
	}
	var pq mldsa65.PublicKey
	return pq.UnmarshalBinary(publicKey[ed25519.PublicKeySize:]) == nil &&
		mldsa65.Verify(&pq, msg, hybridContext, sig[ed25519.SignatureSize:])
}

// RelayID identifies a combined public key on the relay and in envelope headers.
func RelayID(signPublicKey []byte) []byte {
	h := sha256.New()
	h.Write(relayIDContext)
	h.Write(signPublicKey)
	return h.Sum(nil)
}
