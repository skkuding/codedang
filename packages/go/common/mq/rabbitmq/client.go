package rabbitmq

import (
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"os"

	amqp "github.com/rabbitmq/amqp091-go"
)

type TLSConfig struct {
	Enabled bool
	CAPath  string
}

type Client interface {
	ChannelOpen(name string) error
	ExchangeDeclare(name string, typeStr string) error
	QueueDeclare(name string) (amqp.Queue, error)
	QueueBind(queueName string, bindingKey string, exchangeName string) error
}

// Inject configuration dependencies to test TLS setup and error handling
// without relying on filesystem certificate files.
type amqpConfigDeps struct {
	readFile    func(string) ([]byte, error)
	newCertPool func() *x509.CertPool
	appendCerts func(*x509.CertPool, []byte) bool
}

func newAMQPConfig(connectionName string, tlsConfig TLSConfig) (amqp.Config, error) {
	return newAMQPConfigWithDeps(connectionName, tlsConfig, amqpConfigDeps{
		readFile:    os.ReadFile,
		newCertPool: x509.NewCertPool,
		appendCerts: (*x509.CertPool).AppendCertsFromPEM,
	})
}

func newAMQPConfigWithDeps(connectionName string, tlsConfig TLSConfig, deps amqpConfigDeps) (amqp.Config, error) {
	config := amqp.Config{
		Properties: amqp.NewConnectionProperties(),
	}
	config.Properties.SetClientConnectionName(connectionName)

	if !tlsConfig.Enabled {
		return config, nil
	}

	caPEM, err := deps.readFile(tlsConfig.CAPath)
	if err != nil {
		return amqp.Config{}, fmt.Errorf("read RabbitMQ CA certificate: %w", err)
	}

	rootCAs := deps.newCertPool()
	if !deps.appendCerts(rootCAs, caPEM) {
		return amqp.Config{}, fmt.Errorf("parse RabbitMQ CA certificate")
	}

	config.TLSClientConfig = &tls.Config{
		RootCAs:    rootCAs,
		MinVersion: tls.VersionTLS12,
	}

	return config, nil
}
