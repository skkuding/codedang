package rabbitmq

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"math/big"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
)

func TestNewAMQPConfigWithoutTLS(t *testing.T) {
	config, err := newAMQPConfig("consumer", TLSConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if config.TLSClientConfig != nil {
		t.Fatal("TLS config was set while TLS is disabled")
	}
	if got := config.Properties["connection_name"]; got != "consumer" {
		t.Fatalf("connection name = %v, want consumer", got)
	}
}

func TestNewAMQPConfigRejectsUnreadableOrInvalidCA(t *testing.T) {
	t.Run("missing file", func(t *testing.T) {
		_, err := newAMQPConfig("consumer", TLSConfig{Enabled: true, CAPath: filepath.Join(t.TempDir(), "missing.pem")})
		if err == nil || !strings.Contains(err.Error(), "read RabbitMQ CA certificate") {
			t.Fatalf("unexpected error: %v", err)
		}
	})

	t.Run("invalid PEM", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "ca.pem")
		if err := os.WriteFile(path, []byte("not a certificate"), 0600); err != nil {
			t.Fatal(err)
		}
		_, err := newAMQPConfig("consumer", TLSConfig{Enabled: true, CAPath: path})
		if err == nil || err.Error() != "parse RabbitMQ CA certificate" {
			t.Fatalf("unexpected error: %v", err)
		}
	})
}

func TestNewAMQPConfigLoadsCA(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: "test CA"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(time.Hour),
		IsCA:                  true,
		BasicConstraintsValid: true,
		KeyUsage:              x509.KeyUsageCertSign,
	}
	certificate, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: certificate}), 0600); err != nil {
		t.Fatal(err)
	}

	config, err := newAMQPConfig("consumer", TLSConfig{Enabled: true, CAPath: path})
	if err != nil {
		t.Fatal(err)
	}
	if config.TLSClientConfig == nil || config.TLSClientConfig.MinVersion != tls.VersionTLS12 {
		t.Fatalf("unexpected TLS config: %+v", config.TLSClientConfig)
	}
	if got := len(config.TLSClientConfig.RootCAs.Subjects()); got != 1 {
		t.Fatalf("CA subjects = %d, want 1", got)
	}
}

func TestNewAMQPConfig(t *testing.T) {
	const connectionName = "test-connection"
	const caPath = "/etc/codedang/certs/ca.crt"
	certificateBytes := []byte("stub certificate bytes")
	readErr := errors.New("file read failed")

	tests := []struct {
		name      string
		tls       TLSConfig
		readErr   error
		appendOK  bool
		wantCalls []string
		wantTLS   bool
		wantError string
	}{
		{
			name: "ssl_disabled",
			tls:  TLSConfig{Enabled: false, CAPath: caPath},
		},
		{
			name:      "ssl_enabled_success",
			tls:       TLSConfig{Enabled: true, CAPath: caPath},
			appendOK:  true,
			wantCalls: []string{"readFile", "newCertPool", "appendCerts"},
			wantTLS:   true,
		},
		{
			name:      "certificate_read_failure",
			tls:       TLSConfig{Enabled: true, CAPath: caPath},
			readErr:   readErr,
			wantCalls: []string{"readFile"},
			wantError: "read RabbitMQ CA certificate: file read failed",
		},
		{
			name:      "certificate_parse_failure",
			tls:       TLSConfig{Enabled: true, CAPath: caPath},
			wantCalls: []string{"readFile", "newCertPool", "appendCerts"},
			wantError: "parse RabbitMQ CA certificate",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var calls []string
			// Used only for reference identity, not real certificate parsing.
			pool := &x509.CertPool{}
			deps := amqpConfigDeps{
				readFile: func(path string) ([]byte, error) {
					calls = append(calls, "readFile")
					if path != caPath {
						t.Fatalf("certificate path = %q", path)
					}
					if tt.readErr != nil {
						return nil, tt.readErr
					}
					return bytes.Clone(certificateBytes), nil
				},
				newCertPool: func() *x509.CertPool {
					calls = append(calls, "newCertPool")
					return pool
				},
				appendCerts: func(gotPool *x509.CertPool, pemBytes []byte) bool {
					calls = append(calls, "appendCerts")
					if gotPool != pool || !bytes.Equal(pemBytes, certificateBytes) {
						t.Fatal("appendCerts must receive the created pool and certificate bytes")
					}
					return tt.appendOK
				},
			}

			got, err := newAMQPConfigWithDeps(connectionName, tt.tls, deps)
			if !slices.Equal(calls, tt.wantCalls) {
				t.Fatalf("calls = %v, want %v", calls, tt.wantCalls)
			}
			if tt.wantError != "" {
				if err == nil || err.Error() != tt.wantError {
					t.Fatalf("error = %v, want %q", err, tt.wantError)
				}
				if tt.readErr != nil && !errors.Is(err, tt.readErr) {
					t.Fatalf("error must wrap the file read error: %v", err)
				}
				if !reflect.DeepEqual(got, amqp.Config{}) {
					t.Fatalf("config = %+v, want zero config", got)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got.Properties["connection_name"] != connectionName {
				t.Fatalf("connection name = %v, want %q", got.Properties["connection_name"], connectionName)
			}
			if !tt.wantTLS {
				if got.TLSClientConfig != nil {
					t.Fatal("TLS configuration must be nil when SSL is disabled")
				}
				return
			}
			if got.TLSClientConfig == nil {
				t.Fatal("TLS configuration must be initialized")
			}
			if got.TLSClientConfig.RootCAs != pool || got.TLSClientConfig.MinVersion != tls.VersionTLS12 {
				t.Fatal("TLS configuration must preserve the pool and require TLS 1.2 or later")
			}
		})
	}
}
