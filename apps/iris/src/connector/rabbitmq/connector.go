package rabbitmq

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
	instrumentation "github.com/skkuding/codedang/apps/iris/src"
	"github.com/skkuding/codedang/apps/iris/src/common/constants"
	"github.com/skkuding/codedang/apps/iris/src/router"
	"github.com/skkuding/codedang/apps/iris/src/router/response"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/trace"
)

const (
	MessageTimeoutEnv       = "IRIS_MESSAGE_TIMEOUT_MS"
	DefaultMessageTimeoutMS = 10 * 60 * 1000
)

type connector struct {
	consumer Consumer
	producer Producer
	router   router.Router
	Done     chan error
	logger   logger.Logger
}

// NewConnector returns a connector that passes consumed messages to router
// and publishes the results with producer.
func NewConnector(
	consumer Consumer,
	producer Producer,
	router router.Router,
	logger logger.Logger,
) *connector {
	return &connector{consumer, producer, router, make(chan error), logger}
}

// Connect opens the consumer and producer channels and handles each message
// in its own goroutine. It blocks until the delivery channel closes, then
// cleans up the consumer and then the producer. Consumer cleanup can block,
// in which case the producer is not cleaned up.
// It panics if a channel cannot be opened or the queue cannot be subscribed.
func (c *connector) Connect(ctx context.Context) {
	defer func() {
		c.consumer.CleanUp()
		c.producer.CleanUp()
	}()

	err := c.consumer.OpenChannel()
	if err != nil {
		c.logger.Panic(fmt.Sprintf("failed to open channel: %s", err))
	}

	err = c.producer.OpenChannel()
	if err != nil {
		c.logger.Panic(fmt.Sprintf("failed to open channel: %s", err))
	}

	messageCh, err := c.consumer.Subscribe()
	if err != nil {
		c.logger.Panic(fmt.Sprintf("failed to subscribe: %s", err))
	}

	// [mq.ingress]     consume -> handle -> 														  produce
	// [mq.controller]							| controller -> 	controller(result) -> |
	// [handler]													  | handler -> |
	// i.consume(messageCh, i.Done)
	for message := range messageCh {
		go c.handle(message, ctx)
	}

	c.logger.Log(logger.DEBUG, "connector done")
	// running until Consumer is done
	// <-i.Done

	// if err := i.consumer.CleanUp(); err != nil {
	// 	i.logger.Error(fmt.Sprintf("failed to clean up the consumer: %s", err))
	// }
}

// Disconnect does nothing; Connect cleans up when the delivery channel closes.
func (c *connector) Disconnect() {}

// handle routes one message, publishes the results the router sends, and
// then acks the message. It continues the trace from the message headers.
//
// A message without a type or message ID is not routed and gets an error
// response instead. The message is acked without retry even when publishing
// fails. When handling exceeds IRIS_MESSAGE_TIMEOUT_MS (default 10 minutes),
// results not yet published are dropped and the message is acked.
func (c *connector) handle(message amqp.Delivery, ctx context.Context) {
	carrier := convertTableToHeaderCarrier(message.Headers)

	extractedCtx := otel.GetTextMapPropagator().Extract(ctx, carrier)
	span := trace.SpanFromContext(extractedCtx)
	tracer := otel.Tracer("Connector")
	spanCtx, childSpan := tracer.Start(
		extractedCtx,
		instrumentation.GetSemanticSpanName("connector", "handle"),
		trace.WithLinks(trace.Link{SpanContext: span.SpanContext()}), // Client-API로부터 전달받은 SpanContext를 연결
		trace.WithSpanKind(trace.SpanKindConsumer),
	)
	defer childSpan.End()
	timeout, err := messageTimeoutFromEnv()
	if err != nil {
		c.logger.LogWithContext(logger.WARN, fmt.Sprintf("invalid %s: %v; using default", MessageTimeoutEnv, err), spanCtx)
		timeout = time.Duration(DefaultMessageTimeoutMS) * time.Millisecond
	}
	spanCtx, cancel := context.WithTimeout(spanCtx, timeout)
	defer cancel()

	resultChan := make(chan response.Response, 1)
	if message.Type == "" {
		resultChan <- response.Response{Message: response.NewJudgeResponse("", nil, fmt.Errorf("type(message property) must not be empty")).Marshal(), Type: constants.Default}
		close(resultChan)
	} else if message.MessageId == "" {
		resultChan <- response.Response{Message: response.NewJudgeResponse("", nil, fmt.Errorf("message_id(message property) must not be empty")).Marshal(), Type: constants.MessageType(message.Type)}
		close(resultChan)
	} else {
		go func() {
			defer close(resultChan)
			c.router.Route(constants.MessageType(message.Type), message.MessageId, message.Body, resultChan, spanCtx)
		}()
	}

drain:
	for {
		var result response.Response
		var open bool
		select {
		case result, open = <-resultChan:
			if !open {
				break drain
			}
		case <-spanCtx.Done():
			c.logger.LogWithContext(logger.ERROR, fmt.Sprintf("message handling timed out after %s", timeout), spanCtx)
			break drain
		}

		if err := c.producer.Publish(result.Message, spanCtx, string(result.Type)); err != nil {
			c.logger.LogWithContext(logger.ERROR, fmt.Sprintf("failed to publish result: %s: %s", string(result.Message), err), spanCtx)
			// nack
		} else {
			c.logger.LogWithContext(logger.DEBUG, fmt.Sprintf("result published: %s", string(result.Message)), spanCtx)
		}
	}

	if err := message.Ack(false); err != nil {
		c.logger.LogWithContext(logger.ERROR, fmt.Sprintf("failed to ack message: %s: %s", string(message.Body), err), spanCtx)
		// retry
	} else {
		c.logger.LogWithContext(logger.DEBUG, "message ack", spanCtx)
	}
}

// messageTimeoutFromEnv reads IRIS_MESSAGE_TIMEOUT_MS and uses 10 minutes when
// it is unset. It returns an error if the value is not a positive integer.
func messageTimeoutFromEnv() (time.Duration, error) {
	raw := os.Getenv(MessageTimeoutEnv)
	if raw == "" {
		return time.Duration(DefaultMessageTimeoutMS) * time.Millisecond, nil
	}
	milliseconds, err := strconv.Atoi(raw)
	if err != nil || milliseconds <= 0 {
		return 0, fmt.Errorf("must be a positive integer")
	}
	return time.Duration(milliseconds) * time.Millisecond, nil
}
