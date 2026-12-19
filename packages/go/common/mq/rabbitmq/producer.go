package rabbitmq

import (
	"context"
	"fmt"
	"net/http"

	commonlogger "github.com/skkuding/codedang/packages/go/common/logger"

	amqp "github.com/rabbitmq/amqp091-go"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/trace"
)

type Producer interface {
	OpenChannel() error
	Publish([]byte, context.Context, string) error
	CleanUp() error
}

type producer struct {
	connection   *amqp.Connection
	channel      *amqp.Channel
	exchangeName string
	routingKey   string
	Done         chan error
	publishes    chan uint64
	logger       commonlogger.Logger
}

type ProducerConfig struct {
	AmqpURI        string
	ConnectionName string
	ExchangeName   string
	RoutingKey     string
	TLS            TLSConfig
}

func NewProducer(config ProducerConfig, logger commonlogger.Logger) (*producer, error) {
	return newProducer(config, logger, newAMQPConfig, amqp.DialConfig)
}

// Inject configuration and dial functions to test producer initialization
// without connecting to a RabbitMQ broker.
func newProducer(
	config ProducerConfig,
	logger commonlogger.Logger,
	buildConfig func(string, TLSConfig) (amqp.Config, error),
	dial func(string, amqp.Config) (*amqp.Connection, error),
) (*producer, error) {

	// Create New RabbitMQ Connection (go <-> RabbitMQ)
	amqpConfig, err := buildConfig(config.ConnectionName, config.TLS)
	if err != nil {
		return nil, fmt.Errorf("producer: TLS config failed: %w", err)
	}
	connection, err := dial(config.AmqpURI, amqpConfig)
	if err != nil {
		return nil, fmt.Errorf("producer: dial failed: %w", err)
	}

	return &producer{
		connection:   connection,
		channel:      nil,
		exchangeName: config.ExchangeName,
		routingKey:   config.RoutingKey,
		Done:         make(chan error),
		publishes:    make(chan uint64, 8),
		logger:       logger,
	}, nil
}

func (p *producer) OpenChannel() error {
	return p.openChannel(
		(*amqp.Connection).Channel,
		(*amqp.Channel).Confirm,
		(*amqp.Channel).NotifyPublish,
		func(confirms chan amqp.Confirmation) {
			go p.confirmHandler(confirms)
		},
	)
}

// Inject AMQP operations and handler startup to test channel initialization
// without a live broker or background goroutines.
func (p *producer) openChannel(
	open func(*amqp.Connection) (*amqp.Channel, error),
	confirm func(*amqp.Channel, bool) error,
	notifyPublish func(*amqp.Channel, chan amqp.Confirmation) chan amqp.Confirmation,
	startHandler func(chan amqp.Confirmation),
) error {
	var err error

	if p.channel, err = open(p.connection); err != nil {
		return fmt.Errorf("channel: %s", err)
	}

	// put this channel into confirm mode
	// client can ensure all messages successfully received by server
	if err := confirm(p.channel, false); err != nil {
		return fmt.Errorf("channel could not be put into confirm mode: %s", err)
	}
	// add listner for confirmation
	confirms := notifyPublish(p.channel, make(chan amqp.Confirmation, 10))

	startHandler(confirms)

	return nil
}

func (p *producer) confirmHandler(confirms chan amqp.Confirmation) {
	m := make(map[uint64]bool)
	for {
		select {
		case <-p.Done:
			p.logger.Log(commonlogger.INFO, "confirmHandler is stopping")
			return
		case publishSeqNo := <-p.publishes:
			// log.Printf("waiting for confirmation of %d", publishSeqNo)
			m[publishSeqNo] = false
		case confirmed := <-confirms:
			p.logger.Log(commonlogger.DEBUG, fmt.Sprintf("tag : %d", confirmed.DeliveryTag))
			if confirmed.DeliveryTag > 0 {
				if confirmed.Ack {
					p.logger.Log(commonlogger.DEBUG, fmt.Sprintf("confirmed delivery with delivery tag: %d", confirmed.DeliveryTag))
				} else {
					p.logger.Log(commonlogger.ERROR, fmt.Sprintf("failed delivery of delivery tag: %d", confirmed.DeliveryTag))
				}
				delete(m, confirmed.DeliveryTag)
			} else {
				p.logger.Panic(fmt.Sprintf("delivery tag must be a positive integer value: received: %d", confirmed.DeliveryTag))
			}
		}
	}
}

func (p *producer) Publish(result []byte, ctx context.Context, messageType string) error {
	return p.publish(
		result,
		ctx,
		messageType,
		(*amqp.Channel).GetNextPublishSeqNo,
		(*amqp.Channel).PublishWithContext,
	)
}

// Inject AMQP operations to test message construction, publishing,
// and sequence registration without a live broker.
func (p *producer) publish(
	result []byte,
	ctx context.Context,
	messageType string,
	getNextSeqNo func(*amqp.Channel) uint64,
	publish func(*amqp.Channel, context.Context, string, string, bool, bool, amqp.Publishing) error,
) error {
	span := trace.SpanFromContext(ctx)
	tracer := otel.Tracer("Producer")
	spanCtx, childSpan := tracer.Start(
		ctx,
		"producer:publish",
		trace.WithLinks(trace.Link{SpanContext: span.SpanContext()}),
		trace.WithSpanKind(trace.SpanKindProducer),
	)
	defer childSpan.End()

	seqNo := getNextSeqNo(p.channel)
	p.logger.Log(commonlogger.INFO, fmt.Sprintf("publishing %dB body", len(result)))
	p.logger.Log(commonlogger.INFO, string(result))

	carrier := propagation.HeaderCarrier(http.Header{})
	otel.GetTextMapPropagator().Inject(spanCtx, carrier)

	headers := convertHeaderCarrierToTable(carrier)

	// https://www.rabbitmq.com/publishers.html
	if err := publish(p.channel, spanCtx,
		p.exchangeName, // publish to an exchange
		p.routingKey,   // routing to 0 or more queues
		false,          // mandatory
		false,          // immediate
		amqp.Publishing{
			Headers:         headers,
			ContentType:     "application/json",
			ContentEncoding: "",
			Body:            result,
			DeliveryMode:    amqp.Persistent, // 1=non-persistent, 2=persistent
			Priority:        0,
			Type:            messageType, // 0-9
		},
	); err != nil {
		return fmt.Errorf("exchange publish: %s", err)
	}

	p.logger.Log(commonlogger.DEBUG, fmt.Sprintf("published %dB OK", len(result)))
	p.publishes <- seqNo
	return nil
}

func (p *producer) CleanUp() error {
	return p.cleanUp(
		(*amqp.Channel).Close,
		(*amqp.Connection).Close,
	)
}

// Inject close operations to test resource cleanup and error handling.
func (p *producer) cleanUp(
	closeChannel func(*amqp.Channel) error,
	closeConnection func(*amqp.Connection) error,
) error {
	if err := closeChannel(p.channel); err != nil {
		return fmt.Errorf("channel close failed: %s", err)
	}

	if err := closeConnection(p.connection); err != nil {
		return fmt.Errorf("connection close error: %s", err)
	}

	return <-p.Done
}
