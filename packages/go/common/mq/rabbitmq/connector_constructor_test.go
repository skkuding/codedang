package rabbitmq

import (
	"testing"
	"time"

	commonlogger "github.com/skkuding/codedang/packages/go/common/logger"
)

// NewConnector must only store these dependencies, never call their methods.
type connectorConsumerFake struct{ Consumer }
type connectorProducerFake struct{ Producer }
type connectorRouterFake struct{ Router }
type connectorLoggerFake struct{ commonlogger.Logger }

func TestNewConnector(t *testing.T) {
	consumer := &connectorConsumerFake{}
	producer := &connectorProducerFake{}
	router := &connectorRouterFake{}
	logger := &connectorLoggerFake{}
	config := ConnectorConfig{MessageTimeout: 5 * time.Second}

	got := NewConnector(consumer, producer, router, logger, config)

	if got == nil {
		t.Fatal("NewConnector must return a connector")
	}
	if got.consumer != consumer || got.producer != producer || got.router != router || got.logger != logger || got.timeout != config.MessageTimeout {
		t.Fatal("connector must preserve all supplied dependencies and config")
	}
	if got.Done == nil || cap(got.Done) != 0 {
		t.Fatal("Done must be an initialized unbuffered channel")
	}
}
