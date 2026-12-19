package connector

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/skkuding/codedang/apps/iris/src/router"
	"github.com/skkuding/codedang/apps/iris/src/service/logger"
)

// Embedded interfaces deliberately have no implementation: Factory must not
// call their methods. The objects are only used as distinct dependencies.
type factoryConnectorFake struct{ Connector }
type factoryRouterFake struct{ router.Router }

type factoryPanic struct{ message string }

type factoryLoggerSpy struct {
	t      *testing.T
	events *[]string
}

func (l *factoryLoggerSpy) Log(level logger.Level, msg string) {
	l.t.Fatalf("unexpected Log(%v, %q)", level, msg)
}
func (l *factoryLoggerSpy) LogWithContext(level logger.Level, msg string, _ context.Context) {
	l.t.Fatalf("unexpected LogWithContext(%v, %q)", level, msg)
}
func (l *factoryLoggerSpy) Panic(msg string) {
	*l.events = append(*l.events, "panic")
	panic(factoryPanic{msg})
}

func TestFactoryRabbitMQ(t *testing.T) {
	tests := []struct {
		name        string
		module      Module
		wantEvents  []string
		panicPrefix string
	}{
		{
			name:       "success",
			module:     RABBIT_MQ,
			wantEvents: []string{"connector"},
		},
		{
			name:        "invalid_module",
			module:      Module("invalid"),
			wantEvents:  []string{"panic"},
			panicPrefix: "Invalid connector type:",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var events []string
			route := &factoryRouterFake{}
			log := &factoryLoggerSpy{t: t, events: &events}
			providers := Providers{Router: route, Logger: log}
			assembled := &factoryConnectorFake{}

			newMQConnector := func(r router.Router, l logger.Logger) Connector {
				events = append(events, "connector")
				if r != route || l != log {
					t.Fatal("newMQConnector called with wrong dependencies")
				}
				return assembled
			}

			var got Connector
			var recovered any
			func() {
				defer func() { recovered = recover() }()
				got = factory(tt.module, providers, newMQConnector)
			}()
			if !slices.Equal(events, tt.wantEvents) {
				t.Fatalf("calls = %v, want %v", events, tt.wantEvents)
			}
			if tt.panicPrefix != "" {
				p, ok := recovered.(factoryPanic)
				if !ok || !strings.HasPrefix(p.message, tt.panicPrefix) {
					t.Fatalf("panic = %#v, want Logger.Panic with prefix %q", recovered, tt.panicPrefix)
				}
				if got != nil {
					t.Fatal("failed Factory must not return a connector")
				}
				return
			}
			if recovered != nil {
				t.Fatalf("unexpected panic: %v", recovered)
			}
			if got != assembled {
				t.Fatal("Factory must return the connector built from the supplied dependencies")
			}
		})
	}
}

func TestFactoryUnimplementedModules(t *testing.T) {
	tests := []struct {
		module Module
		want   string
	}{
		{HTTP, "HTTP connector need to be implemented"},
		{FILE, "File connector need to be implemented"},
		{CONSOLE, "Console connector need to be implemented"},
	}
	for _, tt := range tests {
		t.Run(string(tt.module), func(t *testing.T) {
			var events []string
			log := &factoryLoggerSpy{t: t, events: &events}
			newMQConnector := func(router.Router, logger.Logger) Connector {
				t.Fatal("unsupported module must not create an MQ connector")
				return nil
			}

			var got Connector
			var recovered any
			func() {
				defer func() { recovered = recover() }()
				got = factory(tt.module, Providers{Logger: log}, newMQConnector)
			}()
			p, ok := recovered.(factoryPanic)
			if !ok || p.message != tt.want {
				t.Fatalf("panic = %#v, want Logger.Panic(%q)", recovered, tt.want)
			}
			if got != nil || !slices.Equal(events, []string{"panic"}) {
				t.Fatalf("connector = %v, calls = %v; want nil and one logger panic", got, events)
			}
		})
	}
}
